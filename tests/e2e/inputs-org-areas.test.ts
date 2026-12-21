// 入力「共有の関心地域」（2026-12-19）: MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から開いた
// ダッシュボードで、一覧を絞り、地図のパネルで範囲を描く・足す（重なりは 1 つに）・部分を消す・頂点を直して保存する。
// 書くのは MIKAGE（の窓口）で、模擬サーバーの地名のレイヤーに入る（ページは ArcGIS へ書かない）。部品が書いたもの（足した地域と、
// 観測記録の属性ルールで変わった地名）は終わりに戻す（ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const AREAS = `${REST}/Alerts/FeatureServer/3`;
const OBS = `${REST}/Observations/FeatureServer/0`;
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
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/\S+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Feature = { attributes: Record<string, string | number | null>; geometry?: { x?: number; y?: number; rings?: number[][][] } };

/** 模擬サーバーの表の行（where で絞る）。 */
async function rowsOf(layer: string, where = "1=1"): Promise<Feature[]> {
  const q = new URLSearchParams({ where, outFields: "*", returnGeometry: "true", f: "json" });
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

const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running");
}, null, { timeout: 60_000 });

/** 地図のパネルの中の点（0〜1 の割合）をクリック（dbl: ダブルクリック）。 */
async function clickMap(fx: number, fy: number, dbl = false): Promise<void> {
  const map = page.locator("section[data-panel=map] .ol-viewport");
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  const x = box.x + box.width * fx;
  const y = box.y + box.height * fy;
  if (dbl) await page.mouse.dblclick(x, y);
  else await page.mouse.click(x, y);
}

/** 入力の部品のパネルを「パネルを追加 ▸ MIKAGE の入力」から足す（その部品の枠）。 */
async function addPart(id: string) {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${id}`);
  const part = page.locator(`.inputPart[data-part=${id}]`);
  await part.waitFor({ timeout: 60_000 });
  return part;
}

/** MIKAGE の答えのお知らせ（画面の下の status）。 */
const said = (text: string) => page.waitForSelector(`text=${text}`, { timeout: 30_000 });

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
  await page.click("#viewDashboard");
  await page.click("#dashNew");
  // 観測記録のデータと、その地図（描く・置くのに使う）
  await page.evaluate(() => {
    const d = (window as unknown as Win).__analysis.dash;
    d.setDataDefs([{ name: "観測記録", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBS_ID" }], []);
    const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null };
    d.putPanel({ ...base, id: "map", kind: "map", title: "地図", x: 6, y: 0, w: 6, h: 10, data: "観測記録", link: "highlight", text: 'SELECT * FROM "観測記録"' });
  });
  await page.waitForSelector("section[data-panel=map] .ol-viewport", { timeout: 60_000 });
  await settled();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** 地図のパネルの中の 2 点（0〜1 の割合）の間をドラッグ。 */
async function dragMap(fx: number, fy: number, tx: number, ty: number): Promise<void> {
  const box = (await page.locator("section[data-panel=map] .ol-viewport").boundingBox())!;
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * (fx + tx) / 2, box.y + box.height * (fy + ty) / 2, { steps: 4 });
  await page.mouse.move(box.x + box.width * tx, box.y + box.height * ty, { steps: 4 });
  await page.mouse.up();
}

/** 地図で 3 点の範囲を描く（ダブルクリックで終わり）。 */
async function drawTriangle(points: [number, number][]): Promise<void> {
  await clickMap(...points[0]);
  await clickMap(...points[1]);
  await clickMap(...points[2], true);
}

describe("入力「共有の関心地域」", () => {
  it("一覧: 関心地域・両方（地名も）・言葉で絞る・開くとつながる依頼と画像", async () => {
    const part = await addPart("org_areas");
    for (const name of ["横須賀港", "横須賀本港", "長浦港"]) await part.locator(".orgAreaRow", { hasText: name }).first().waitFor({ timeout: 60_000 });
    expect(await part.locator(".orgAreaRow", { hasText: "東京湾" }).count()).toBe(0);
    await part.locator("label:has-text('地名も')").click();
    await part.locator(".orgAreaRow", { hasText: "東京湾" }).waitFor();
    await part.locator("label:has-text('地名も')").click();
    await part.locator(".orgAreaRow", { hasText: "東京湾" }).waitFor({ state: "detached" });
    await part.locator("input[aria-label^=名前・よみがな]").fill("ながうら");
    await expect.poll(() => part.locator(".orgAreaRow").count()).toBe(1);
    await part.locator(".orgAreaRow", { hasText: "長浦港" }).locator("button").click();
    await part.locator("text=「長浦港」を直す").waitFor();
    expect(await part.locator("input[aria-label=よみがな]").inputValue()).toBe("ながうらこう");
    await part.locator(".orgAreaFacts:has-text('撮像依頼:')").waitFor();
    await part.locator(".orgAreaImages").waitFor();
    await expect.poll(() => part.locator(".orgAreaImages").textContent(), { timeout: 30_000 }).not.toContain("検索中");
    await part.locator("input[aria-label^=名前・よみがな]").fill("");
  });

  it("新しく: 描く・足す（重なりは 1 つ）・部分を消す・頂点を直して保存、更新（属性ルールも流す）", async () => {
    const part = page.locator(".inputPart[data-part=org_areas]");
    const before = new Map((await rowsOf(OBS)).map((f) => [Number(f.attributes.OBJECTID), f.attributes.NAMED_AREA_OBJECTID]));
    let oid = 0;
    try {
      await part.locator("button:has-text('新しく')").click();
      await part.locator("text=新しい共有の関心地域").waitFor();
      await part.locator("input[aria-label=名前]").fill("e2e 新しい港");
      await part.locator("select[aria-label=カテゴリー]").selectOption("PORT");
      // 描く → 重なる範囲を足す（1 か所のまま）
      await part.locator(".drawButton").click();
      await page.waitForSelector(".mapDrawAsk");
      await drawTriangle([[0.40, 0.40], [0.55, 0.40], [0.47, 0.55]]);
      await part.locator(".shapeText:has-text('地域（頂点 3）')").waitFor();
      await part.locator(".addPartButton").click();
      await page.waitForSelector(".mapDrawAsk:has-text('重なる部分は 1 つに')");
      await drawTriangle([[0.47, 0.35], [0.60, 0.50], [0.45, 0.50]]);
      await part.locator(".shapeText:has-text('地域（頂点')").waitFor();
      expect(await part.locator(".shapeText").textContent()).not.toContain("か所");
      // 離れた範囲を足す（2 か所）→ 部分を消す（押した部分を外し、1 か所になったら終わる）
      await part.locator(".addPartButton").click();
      await drawTriangle([[0.75, 0.75], [0.85, 0.75], [0.80, 0.85]]);
      await part.locator(".shapeText:has-text('2 か所')").waitFor();
      await part.locator(".removePartButton").click();
      await page.waitForSelector(".mapDrawAsk:has-text('消す部分をクリック')");
      await clickMap(0.80, 0.78);
      await part.locator(".shapeText:has-text('2 か所')").waitFor({ state: "detached" });
      await page.waitForSelector(".mapDrawAsk", { state: "detached" });
      // 保存（管理番号は付番）
      await part.locator(".orgAreaSave").click();
      await said("「e2e 新しい港」を保存");
      const saved = await rowsOf(AREAS, "NAME = 'e2e 新しい港'");
      expect(saved).toHaveLength(1);
      oid = Number(saved[0].attributes.OBJECTID);
      expect(saved[0].attributes).toMatchObject({ AREA_USE: "関心地域", CATEGORY_ID: "PORT", ACTIVE: 1 });
      expect(String(saved[0].attributes.NAMED_AREA_ID)).toMatch(/^NA-\d{6}$/);
      expect(saved[0].geometry?.rings).toHaveLength(1);
      const corners = saved[0].geometry!.rings![0].length;
      await part.locator("text=「e2e 新しい港」を直す").waitFor();
      await part.locator(".orgAreaRow", { hasText: "e2e 新しい港" }).waitFor();
      // 頂点を直す: 頂点（はじめに描いた点）をドラッグ → 更新で形が変わる（頂点の数は同じ）
      await part.locator(".editVerticesButton").click();
      await page.waitForSelector(".mapDrawAsk:has-text('頂点をドラッグで動かす')");
      await dragMap(0.40, 0.40, 0.33, 0.33);
      await part.locator(".shapeText:has-text('（描いた形）')").waitFor();
      await page.click(".mapDrawAsk button:has-text('終わる')");
      await part.locator("input[aria-label=よみがな]").fill("いーつーいーあたらしいみなと");
      // 更新のあと、部品はこの地域と画像を読み直す。読み終わるまで待つ（先に後片付けで消すと「この地域はもうない」（400）になる）
      const reread = page.waitForResponse(/\/input\/org_areas\/get$/)
        .then(() => page.waitForRequest(/\/input\/org_areas\/images$/)).then((r) => r.response());
      await Promise.all([reread, part.locator(".orgAreaSave").click().then(() => said("「e2e 新しい港」を更新"))]);
      const now = (await rowsOf(AREAS, `OBJECTID = ${oid}`))[0];
      expect(now.attributes.NAME_KANA).toBe("いーつーいーあたらしいみなと");
      expect(now.geometry!.rings![0]).toHaveLength(corners);
      expect(JSON.stringify(now.geometry!.rings)).not.toBe(JSON.stringify(saved[0].geometry!.rings));
    } finally {
      // 後片付け: 足した地域を消し、属性ルールで地名が変わった観測記録を元に（模擬サーバーのルールが今の地名で計算し直す）
      if (oid) await edit(AREAS, { deletes: [oid] });
      await removeWhere(AREAS, "NAME = 'e2e 新しい港'");
      const changed = (await rowsOf(OBS)).filter((f) => before.get(Number(f.attributes.OBJECTID)) !== f.attributes.NAMED_AREA_OBJECTID);
      if (changed.length) await edit(OBS, { updates: changed.map((f) => ({ attributes: { OBJECTID: f.attributes.OBJECTID, NAMED_AREA_OBJECTID: before.get(Number(f.attributes.OBJECTID)) ?? null } })) });
    }
  });

  it("ページは ArcGIS へ書かない（書くのは MIKAGE）・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
