// 表示の部品「対象物の流れ」（A8）: MIKAGE の表示の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）が
// 模擬サーバーの画像カタログの GeoTIFF を GDAL で読み、記録のまわりを切り出して補正した PNG を渡す。観測記録は模擬サーバーの
// 2 件（最初の画像の船 1・2）に、同じ船の残りの画像の記録を足したデータ（在・不可・消失・不在）。絵はブラウザに残らない
// （no-store）。このページは ArcGIS へ書かない（notARead）。MIKAGE の Python に GDAL が要る（なければ絵なしの枠だけを見る）。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
/** 読んだ絵（問い・状態・種類・残し方）。 */
const chips: { q: URLSearchParams; status: number; type: string; cache: string }[] = [];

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

type Plan = { id: string; satellite: string; acquired: number; ships: { n: number; lon: number; lat: number; heading: number; length: number; width: number }[] };
type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };
type Sel = { panel: string; label: string; dims: string[]; tuples: unknown[][] };
const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as Sel[]);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

/** 模擬サーバーの記録の船の ID と名前（sample.py: 船 n の OBJECT_ID は UUID(int=n+1)、名前は 船舶-(n+1)）。 */
const objectId = (n: number) => `00000000-0000-0000-0000-${String(n + 1).padStart(12, "0")}`;
const sq = (v: string | number | null) => (v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`);
const jst = (ms: number) => new Date(ms + 9 * 3600000).toISOString().slice(0, 19).replace("T", " ");

/**
 * 観測記録のデータ: 模擬サーバーの観測記録（最初の画像の船 1・2）と、同じ船の 2 枚目からの画像の記録。船がいない画像は
 * 「いない」（直前が在なら消失、続けば不在）、船 1 の 3 枚目は不可（雲）。位置は船の位置（いない・不可は最後の位置）。
 */
function demo(plans: Plan[]): string {
  const cols = "OBS_ID, OBJECT_ID, OBJECT_NAME, KIND, IMAGE_ID, IMAGE_NAME, IMAGE_TIME, PRESENT, UNSEEN_REASON, ACTIVITY, LENGTH_M, WIDTH_M, HEADING, SATELLITE, SHAPE";
  const first = [objectId(0), objectId(1)].map(sq).join(", ");
  const parts = [`SELECT ${cols} FROM TBL_OBSERVATION WHERE IMAGE_ID = ${sq(plans[0].id)} AND OBJECT_ID IN (${first})`];
  for (const n of [0, 1]) {
    let last = plans[0].ships.find((s) => s.n === n)!;
    plans.slice(1).forEach((p, k) => {
      const ship = p.ships.find((s) => s.n === n);
      const cloud = n === 0 && k === 1;
      if (ship && !cloud) last = ship;
      // 船 2 は最後の画像で東へ 0.01°（約 900 m）動いた（模擬の船は数十 m しか揺れない）
      const at = ship && n === 1 && k === 4 ? { ...ship, lon: ship.lon + 0.01 } : ship ?? last;
      const present = cloud ? null : ship ? 1 : 0;
      const v = [`F-${n}-${k + 1}`, objectId(n), `船舶-${n + 1}`, n === 0 ? "船舶 > 貨物船" : "船舶 > 支援船", p.id, `${p.id}.tif`, jst(p.acquired), present,
        cloud ? "雲" : null, ship && !cloud ? (k % 2 ? "航行" : "停泊") : null, at.length, at.width, Math.round(at.heading * 10) / 10, p.satellite,
        `POINT (${at.lon.toFixed(7)} ${at.lat.toFixed(7)})`];
      parts.push(`SELECT ${v.map(sq).join(", ")}`);
    });
  }
  return parts.join("\nUNION ALL ");
}

/**
 * 船 n の記録の状態（撮像日時の順。demo と同じ: 船 1 の 3 枚目は不可、船がいない画像は直前が在なら消失）。画像の時刻は
 * 「1 時間より前」に寄せるため、日付が変わってすぐは最後の画像が 1 日前になり、並びが計画の順と変わる（sample.py）。
 */
function statesOf(n: number): string[] {
  const rows = plans.map((p, i) => ({ t: p.acquired, s: n === 0 && i === 2 ? "不可" : p.ships.some((s) => s.n === n) ? "在" : "いない" }));
  rows.sort((a, b) => a.t - b.t);
  return rows.map((r, i) => (r.s !== "いない" ? r.s : rows[i - 1]?.s === "在" ? "消失" : "不在"));
}

const box = () => page.locator("section[data-kind=view] [data-part=obs_flow]");
const chipStates = (who: string) => box().locator(`.flowThing[data-who="${who}"] .flowChip`).evaluateAll((xs) => xs.map((x) => (x as HTMLElement).dataset.state));

let plans: Plan[] = [];

beforeAll(async () => {
  // 最初の 6 枚（ほかのテストが模擬サーバーに足す新着の画像は使わない）
  plans = (JSON.parse(readFileSync(join(dirname(inject("config")), "files", "catalog", "images.json"), "utf-8")) as Plan[]).slice(0, 6);
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  page.on("response", (r) => {
    const m = /\/mikage\/view\/obs_flow\/chip\?(.+)$/.exec(r.url());
    if (m) chips.push({ q: new URLSearchParams(m[1]), status: r.status(), type: r.headers()["content-type"] ?? "", cache: r.headers()["cache-control"] ?? "" });
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.evaluate((text) => {
    const d = (window as unknown as Win).__analysis.dash;
    const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, link: "filter", build: null };
    d.create([{ ...base, id: "names", kind: "table", title: "対象物", x: 0, y: 0, w: 3, h: 6, data: "観測", text: 'SELECT OBJECT_NAME, COUNT(*) AS N FROM "観測" GROUP BY OBJECT_NAME ORDER BY OBJECT_NAME' }],
      [{ name: "観測", lang: "sql", text, key: "OBS_ID" }]);
  }, demo(plans));
  await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["観測"]?.state === "done", null, { timeout: 60_000 });
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("対象物の流れ", () => {
  it("パネルを追加 ▸ MIKAGE の表示: 観測記録と基礎情報 ▸ 対象物の流れ（観測記録を読むデータを使う）", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-obs_flow");
    await box().waitFor({ timeout: 60_000 });
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string }[]; panels: { kind: string; data: string; view?: { part: string } }[] });
    const v = l.panels.find((p) => p.kind === "view")!;
    expect(v.view).toEqual({ part: "obs_flow" });
    expect(v.data).toBe("観測");
    expect(l.data.map((d) => d.name)).toEqual(["観測"]);
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = false; });
    await settled();
  });

  it("はじめは最後に記録した個体。記録は撮像日時の順で、状態は MIKAGE と同じ決め方（枠の色）", async () => {
    // 船 1・2 とも最後の画像まで記録がある: 一覧の先頭（同じ時刻なら名前の順）
    await expect.poll(() => box().locator(".flowThing").count(), { timeout: 30_000 }).toBe(1);
    const select = box().locator("select[aria-label=対象の個体]");
    expect(await select.locator("option").allInnerTexts()).toEqual([
      expect.stringContaining("船舶-1（船舶 > 貨物船）"), expect.stringContaining("船舶-2（船舶 > 支援船）"),
    ]);
    // 船 1 は 5 枚目（k=4）にいない、船 2 は 4 枚目（k=3）にいない（sample.py: (k + n) % 5 == 4 は去った）
    expect(statesOf(0).filter((x) => x === "消失")).toHaveLength(1);
    expect(await chipStates(objectId(0))).toEqual(statesOf(0));
    expect(await box().locator(".flowThing .flowName").innerText()).toBe("船舶-1");
    expect(await box().locator(".flowLegend").innerText()).toContain("消失");
    const first = box().locator(".flowChip").first();
    expect(await first.getAttribute("title")).toContain(`${plans[0].id}.tif`);
    await select.selectOption(objectId(1));
    await expect.poll(() => chipStates(objectId(1))).toEqual(statesOf(1));
    // 動いた記録には前の確認からの距離（30 m まではゆれとして出さない）
    const moves = (await box().locator(".flowMove").allInnerTexts()).filter(Boolean);
    expect(moves.length).toBeGreaterThanOrEqual(1);
    expect(moves.every((m) => /^→ (\d+ m|\d+\.\d km)$/.test(m))).toBe(true);
    expect(moves.some((m) => /^→ (8|9)\d\d m$/.test(m))).toBe(true);
  });

  it.skipIf(!GDAL)("絵は MIKAGE が画像から切り出した PNG（ブラウザに残さない）。中心は記録、広さは長さの 2.5 倍", async () => {
    await expect.poll(() => box().locator(".flowChip img").count(), { timeout: 60_000 }).toBe(6);
    const ok = chips.filter((c) => c.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(6);
    expect(ok.every((c) => c.type === "image/png" && c.cache === "no-store")).toBe(true);
    const ship = plans[0].ships.find((s) => s.n === 1)!;
    const q = ok.find((c) => c.q.get("image") === plans[0].id && c.q.get("lon") === String(Number(ship.lon.toFixed(7))))!.q;
    expect(Number(q.get("span"))).toBe(Math.round(Math.max(...plans.flatMap((p) => p.ships.filter((s) => s.n === 1).map((s) => s.length))) * 2.5));
    expect(q.get("size")).toBe("112");
    expect(q.get("stretch")).toBeNull(); // 明るさは画像全体で合わせる（既定）
    // 絵に色のある画素（読めた）、印は SVG
    const lit = await box().locator(".flowChip img").first().evaluate(async (img) => {
      const i = img as HTMLImageElement;
      await i.decode();
      const c = document.createElement("canvas");
      c.width = i.naturalWidth;
      c.height = i.naturalHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(i, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let k = 3; k < d.length; k += 4) if (d[k] > 0) n++;
      return n / (c.width * c.height);
    });
    expect(lit).toBeGreaterThan(0.9);
    expect(await box().locator(".flowChip .flowMark").count()).toBe(6);
  });

  it("絵を押すとその記録を選ぶ（選択は「名前 日時」、Ctrl で足す・もう一度で外す）", async () => {
    const chip = box().locator(".flowChip[data-state=消失]");
    await chip.click();
    await settled();
    const sel = (await selections()).find((s) => s.dims[0] === "OBS_ID")!;
    expect(sel.label).toMatch(/^船舶-2 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(sel.tuples).toEqual([["F-1-3"]]);
    expect(await chip.getAttribute("aria-pressed")).toBe("true");
    await box().locator(".flowChip[data-state=在]").first().click({ modifiers: ["Control"] });
    await settled();
    expect((await selections()).find((s) => s.dims[0] === "OBS_ID")!.tuples.length).toBe(2);
    await page.click("text=すべて解除");
    await settled();
    expect(await selections()).toEqual([]);
  });

  it("ほかのパネルで選ぶと、その個体の流れ（選んだ個体すべて）", async () => {
    const row = (name: string) => page.locator("section[data-panel=names] tbody tr[data-row]", { has: page.locator(`td:text-is('${name}')`) }).first();
    await row("船舶-1").click();
    await settled();
    await expect.poll(() => box().locator(".flowPicked").innerText()).toContain("ほかのパネルで選んだ 1 個体");
    expect(await box().locator(".flowThing .flowName").allInnerTexts()).toEqual(["船舶-1"]);
    expect(await box().locator("select[aria-label=対象の個体]").count()).toBe(0);
    await row("船舶-2").click({ modifiers: ["Control"] });
    await settled();
    await expect.poll(() => box().locator(".flowThing .flowName").allInnerTexts()).toEqual(expect.arrayContaining(["船舶-1", "船舶-2"]));
    await page.click("text=すべて解除");
    await settled();
  });

  it.skipIf(!GDAL)("見え方: 前端を上に（√2 倍を読んで回す）・広さ・大きさ・明るさ（絵ごと）", async () => {
    const before = chips.length;
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const l = d.layout.value as { panels: { kind: string; view?: unknown }[] };
      const p = l.panels.find((x) => x.kind === "view")!;
      d.putPanel({ ...p, view: { part: "obs_flow", opts: { turn: true, span: 500, size: 160, stretch: "chip" } } });
    });
    await expect.poll(() => chips.slice(before).filter((c) => c.status === 200).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(6);
    const q = chips.slice(before).find((c) => c.status === 200)!.q;
    expect(q.get("span")).toBe("707.1");
    expect(q.get("size")).toBe("226");
    expect(q.get("stretch")).toBe("chip");
    await expect.poll(() => box().locator(".flowChip img").first().getAttribute("style")).toMatch(/rotate\(-?\d/);
    expect((await box().locator(".flowChip").first().boundingBox())!.width).toBeCloseTo(166, 0);
  });

  it("絵が読めない記録は理由だけ（枠からはみ出さない・印を重ねない）", async () => {
    const why = "OPTX1_20261218_0130 の画像の場所が不明（画像カタログの場所の列が空。管理者に連絡）";
    await page.route(/\/mikage\/view\/obs_flow\/chip\?/, (r) => r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: { message: why } }) }));
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { kind: string }[] }).panels.find((x) => x.kind === "view")!;
      d.putPanel({ ...p, view: { part: "obs_flow", opts: { span: 200 } } });
    });
    await expect.poll(() => box().locator(".flowWhy").count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
    expect(await box().locator(".flowMark").count()).toBe(0);
    const over = await box().locator(".flowChip").evaluateAll((xs) => xs.some((x) => {
      const a = x.getBoundingClientRect();
      const b = x.querySelector(".flowWhy")!.getBoundingClientRect();
      return b.top < a.top - 1 || b.bottom > a.bottom + 1 || b.left < a.left - 1 || b.right > a.right + 1;
    }));
    expect(over).toBe(false);
    expect(await box().locator(".flowWhy").first().innerText()).toContain("画像の場所が不明");
    await page.unroute(/\/mikage\/view\/obs_flow\/chip\?/);
  });

  it("ArcGIS へ書かない・画面の誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
