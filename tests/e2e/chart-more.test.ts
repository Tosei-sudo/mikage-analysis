// グラフの形の足し（2026-12-20 設計 A7・B6）: タイムライン（MIKAGE の表から 1 押し）・サンキー・ツリーマップ・サンバースト・
// 箱ひげ・レーダーがダッシュボードで描け、印を押すとその記録を選んでほかのパネルを絞る。MIKAGE の窓口（QGIS_SKYWATCH の
// analysis_server を MIKAGE なしで立てたもの）から開く。
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { chartReady, clickMark } from "./chart";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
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

type Sel = { panel: string; data: string; where: string };
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
type Dash = {
  results: { value: R }; selections: { value: Sel[] }; layout: { value: { data: { name: string }[]; panels: { id: string; title: string; text: string; chart: unknown }[] } };
  blankPanel(kind: string): Record<string, unknown>; putPanel(p: Record<string, unknown>): void;
  setDataDefs(d: unknown[], l: unknown[]): void;
};
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash } };
const results = () => page.evaluate(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value;
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { state: v.state, error: v.error, rows: v.answer?.rows.length ?? -1 }]));
});
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value.map((s) => ({ data: s.data, where: s.where })));
const panelOf = (title: string) => page.evaluate((t) => (window as unknown as Win).__analysis.dash.layout.value.panels.find((p) => p.title === t) ?? null, title);
const scope = (id: string) => `section[data-panel="${id}"]`;
/** パネルのグラフの系列の種類（描けていなければ []）。 */
const drawn = (id: string) => page.evaluate((sc) => {
  const el = document.querySelector(`${sc} .echart`);
  return el ? (window as unknown as { __analysis: { chart: { typesAt(el: Element): string[] } } }).__analysis.chart.typesAt(el) : [];
}, scope(id));

const DAY = 86_400_000;
const undo: (() => Promise<unknown>)[] = [];
/** 模擬サーバーの表に行を足す（終わったら消す: ほかのテストも使う）。 */
async function add(layer: string, rows: Record<string, unknown>[]): Promise<void> {
  const url = `${/https?:\/\/[^"]+?\/rest\/services/.exec(readFileSync(inject("config"), "utf8"))![0]}/${layer}/applyEdits`;
  const ask = async (form: Record<string, string>) => await (await fetch(url, { method: "POST", body: new URLSearchParams({ f: "json", ...form }) })).json() as { addResults: { success: boolean; objectId: number }[] };
  const { addResults } = await ask({ adds: JSON.stringify(rows.map((attributes) => ({ attributes }))) });
  expect(addResults.map((x) => x.success)).toEqual(rows.map(() => true));
  undo.push(() => ask({ deletes: addResults.map((x) => x.objectId).join(",") }));
}
/** 見本の撮像依頼「横須賀 定点」に、採用 4 回（撮像済み 3・画像 2）と見送り 1 行、画像 1 枚の判読済み。 */
async function addSteps(): Promise<void> {
  const today = Math.floor(Date.now() / DAY) * DAY;
  const row = (day: number, more: Record<string, unknown>) => ({ RUN_ID: `GANTT-${day}`, REQ_ID: "00000000-0000-0000-0000-000000001388", REQ_NAME: "横須賀 定点", TARGET_DATE: today + day * DAY, TARGET_DAY: new Date(today + day * DAY).toISOString().slice(0, 10), RESULT: "採用", ...more });
  await add("Requests/FeatureServer/1", [
    row(-3, { CAPTURED: "撮像済み", IMAGE_ID: "GANTT_A" }), row(-2, { CAPTURED: "撮像済み", IMAGE_ID: "GANTT_B" }), row(-1, { CAPTURED: "撮像済み" }), row(2, {}),
    row(-4, { RUN_ID: "GANTT-OUT", RESULT: "見送り" }),
  ]);
  await add("Work/FeatureServer/3", [{ IMAGE_ID: "GANTT_A", DONE_USER: "root", DONE_AT: today - DAY }]);
}

beforeAll(async () => {
  await addSteps();
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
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
  for (const back of undo.splice(0)) await back();
});

describe("タイムライン（MIKAGE の表から）", () => {
  it("「タイムライン ▸ 撮像依頼の期間・衛星の障害の期間・地点ごとの撮像予定」を 1 押しで足す", async () => {
    for (const id of ["request", "outage", "shot"]) {
      await page.click("#dashAddPanel");
      await page.hover("#addTimeline");
      await page.click(`#addTimeline-${id}`);
      await page.waitForFunction(() => document.querySelectorAll("[role=menu]").length === 0);
      await settled();
    }
    // データを足すとつなぐ列を自動で足し、問い直す: 落ち着いてから
    await page.waitForTimeout(500);
    await settled();
    const r = await results();
    expect(Object.values(r).filter((x) => x.state === "error")).toEqual([]);
    const data = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value.data.map((d) => d.name));
    expect(data).toEqual(["撮像依頼", "衛星の障害", "撮像予定"]);
    const req = (await panelOf("撮像依頼の期間"))!;
    expect(req.chart).toMatchObject({ kind: "timeline", x: "REQ_NAME", ys: ["START_AT", "END_AT"] });
    const out = (await panelOf("衛星の障害の期間"))!;
    expect(out.text).toContain('AS "障害の終わり"');
    expect((await panelOf("地点ごとの撮像予定"))!.chart).toMatchObject({ kind: "timeline", ys: ["PASS_TIME"] });
    // 見本のデータは撮像依頼だけ記録あり（撮像予定・衛星の障害は空: 「データなし」）
    await chartReady(page, scope(req.id));
    expect(r[req.id]?.rows).toBeGreaterThan(1);
    for (const t of ["衛星の障害の期間", "地点ごとの撮像予定"]) {
      const id = (await panelOf(t))!.id;
      await expect.poll(async () => (await results())[id]?.state, { timeout: 30_000 }).toBe("done");
    }
  });

  it("帯を押すとその記録を選び、同じデータのパネルを絞る", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.putPanel({ ...d.blankPanel("table"), id: "reqList", title: "依頼の一覧", data: "撮像依頼", x: 0, y: 30, w: 6, h: 5 });
    });
    await settled();
    const all = (await results()).reqList.rows;
    expect(all).toBeGreaterThan(1);
    const req = (await panelOf("撮像依頼の期間"))!;
    await page.locator(scope(req.id)).scrollIntoViewIfNeeded();
    await clickMark(page, scope(req.id), "v0", 0);
    await settled();
    const sel = await selections();
    expect(sel.map((s) => s.data)).toEqual(["撮像依頼"]);
    expect(sel[0].where).toContain("REQ_ID");
    expect((await results()).reqList.rows).toBeLessThan(all);
    await page.click("button:has-text('すべて解除')");
    await settled();
  });
});

describe("サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー", () => {
  it("記録をそのまま渡して描く（データから作る・自分の問い）", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const blank = d.blankPanel("chart");
      const records = { group: "", time: "", measure: "count", of: "", split: "", records: true };
      d.putPanel({ ...blank, id: "flow", title: "依頼の流れ", data: "撮像依頼", text: "", build: records, link: "filter", x: 0, y: 40, w: 6, h: 6,
        chart: { kind: "sankey", x: "CATEGORY", ys: [""], color: "", levels: ["STATUS", "PRIORITY"] } });
      d.putPanel({ ...blank, id: "tree", title: "依頼の内訳", data: "撮像依頼", text: "", build: records, link: "filter", x: 6, y: 40, w: 6, h: 6,
        chart: { kind: "treemap", x: "CATEGORY", ys: [""], color: "", levels: ["STATUS"] } });
      d.putPanel({ ...blank, id: "sun", title: "依頼の内訳（円）", data: "撮像依頼", text: "", build: records, link: "filter", x: 0, y: 46, w: 4, h: 6,
        chart: { kind: "sunburst", x: "CATEGORY", ys: [""], color: "", levels: ["STATUS"] } });
      d.putPanel({ ...blank, id: "box", title: "全長のばらつき", data: "", build: null, link: "none", x: 4, y: 46, w: 4, h: 6,
        text: "SELECT KIND, LENGTH_M FROM TBL_OBSERVATION WHERE LENGTH_M IS NOT NULL", chart: { kind: "box", x: "LENGTH_M", ys: [], color: "KIND" } });
      d.putPanel({ ...blank, id: "radar", title: "諸元の比べ", data: "", build: null, link: "none", x: 8, y: 46, w: 4, h: 6,
        text: "SELECT KIND, LENGTH_M, WIDTH_M, HEADING FROM TBL_OBSERVATION WHERE LENGTH_M IS NOT NULL", chart: { kind: "radar", x: "KIND", ys: ["LENGTH_M", "WIDTH_M", "HEADING"], color: "" } });
    });
    await settled();
    const r = await results();
    for (const id of ["flow", "tree", "sun", "box", "radar"]) {
      expect(r[id]?.state, id).toBe("done");
      expect(r[id]?.rows, id).toBeGreaterThan(0);
      // 描いた系列の形（ECharts の系列の種類）
      await expect.poll(async () => (await drawn(id))[0], { timeout: 30_000 }).toBe({ flow: "sankey", tree: "treemap", sun: "sunburst", box: "boxplot", radar: "radar" }[id]);
    }
  });

  it("サンキーの節を押すと、そこを通る記録を選ぶ", async () => {
    const all = (await results()).reqList.rows;
    await page.locator(scope("flow")).scrollIntoViewIfNeeded();
    await clickMark(page, scope("flow"), "v0", 0);
    await settled();
    const sel = await selections();
    expect(sel.map((s) => s.data)).toEqual(["撮像依頼"]);
    const now = (await results()).reqList.rows;
    expect(now).toBeGreaterThan(0);
    expect(now).toBeLessThanOrEqual(all);
    await page.click("button:has-text('すべて解除')");
    await settled();
  });

  it("撮像依頼の流れ（ファネル）: 撮像依頼 → 撮像 → 画像 → 判読 → 通報、チームごと。段を押すとその依頼を選ぶ", async () => {
    await page.click("button:has-text('すべて解除')").catch(() => {});
    await page.click("#dashAddPanel");
    await page.click("#addRequestFunnel");
    await page.waitForFunction(() => document.querySelectorAll("[role=menu]").length === 0);
    await page.waitForTimeout(500);
    await settled();
    const p = (await panelOf("撮像依頼の流れ"))!;
    expect(p.chart).toMatchObject({ kind: "funnel", x: "撮像依頼", levels: ["撮像", "画像", "判読", "通報"], color: "REQUEST_GROUP" });
    await expect.poll(async () => (await results())[p.id]?.state, { timeout: 30_000 }).toBe("done");
    const rows = (await results())[p.id].rows;
    expect(rows).toBeGreaterThan(1);
    await expect.poll(async () => (await drawn(p.id))[0], { timeout: 30_000 }).toBe("custom");
    // 段の列（撮像・画像・判読・通報）は 1・0
    const flags = await page.evaluate((id) => {
      const a = (window as unknown as { __analysis: { dash: { results: { value: Record<string, { answer?: { columns: string[]; rows: unknown[][] } }> } } } }).__analysis.dash.results.value[id].answer!;
      const at = ["撮像依頼", "撮像", "画像", "判読", "通報"].map((c) => a.columns.indexOf(c));
      return [...new Set(a.rows.flatMap((r) => at.map((i) => r[i])))];
    }, p.id);
    expect(flags.every((v) => v === 0 || v === 1)).toBe(true);
    await page.locator(scope(p.id)).scrollIntoViewIfNeeded();
    await clickMark(page, scope(p.id), "v0", 0);
    await settled();
    const sel = await selections();
    expect(sel.map((x) => x.data)).toEqual(["撮像依頼の流れ"]);
    expect(sel[0].where).toContain("REQ_ID");
    await page.click("button:has-text('すべて解除')");
    await settled();
  });

  it("撮像依頼の段取り: 依頼・撮像・判読 の行に進捗と矢印。帯を押すとその依頼を選ぶ", async () => {
    await page.click("#dashAddPanel");
    await page.hover("#addTimeline");
    await page.click("#addTimeline-steps");
    await page.waitForFunction(() => document.querySelectorAll("[role=menu]").length === 0);
    await page.waitForTimeout(500);
    await settled();
    const p = (await panelOf("撮像依頼の段取り"))!;
    expect(p.chart).toMatchObject({ kind: "timeline", x: "作業", ys: ["始まり", "終わり", "進捗"], levels: ["前の作業"] });
    await expect.poll(async () => (await results())[p.id]?.state, { timeout: 30_000 }).toBe("done");
    const rows = await page.evaluate((id) => {
      const a = (window as unknown as Win).__analysis.dash.results.value[id].answer!;
      const at = ["作業", "進捗", "前の作業"].map((c) => a.columns.indexOf(c));
      return a.rows.map((r) => at.map((i) => r[i])).filter((r) => String(r[0]).startsWith("横須賀 定点"));
    }, p.id);
    // 撮像 = 撮像済み 3 ÷ 出力 4 回、判読 = 判読済み 1 ÷ 画像 2 枚
    expect(rows).toEqual([["横須賀 定点 ▸ 依頼", null, null], ["横須賀 定点 ▸ 撮像", 0.75, "横須賀 定点 ▸ 依頼"], ["横須賀 定点 ▸ 判読", 0.5, "横須賀 定点 ▸ 撮像"]]);
    // 帯（依頼・撮像・判読）・前後関係の線・行のまとまりの線
    await page.locator(scope(p.id)).scrollIntoViewIfNeeded();
    await expect.poll(() => drawn(p.id), { timeout: 30_000 }).toEqual(["custom", "custom", "custom", "custom", "custom"]);
    await clickMark(page, scope(p.id), "v1", 0);
    await settled();
    const sel = await selections();
    expect(sel.map((x) => x.data)).toEqual(["撮像依頼の段取り"]);
    expect(sel[0].where).toContain("REQ_ID");
    await page.click("button:has-text('すべて解除')");
    await settled();
  });

  it("書き込みの要求・画面のエラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
