// ダッシュボードの汎用の絞り込み（2026-12-19）: MIKAGE の表のデータを足すと決まった組で自動でつなぎ、衛星で選べばその衛星の
// 撮像依頼（衛星の並び SATELLITES のどれか・シリーズだけの依頼はそのシリーズ）、画像で選べば依頼の履歴でたどった依頼に絞る。
// 模擬サーバーの撮像依頼に衛星・シリーズを入れ、依頼の履歴に撮像した画像を足す（終わりに戻す。ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const LEDGER = `${REST}/Requests/FeatureServer/0`;
const HISTORY = `${REST}/Requests/FeatureServer/1`;
const CATALOG = `${REST}/Catalog/FeatureServer/0`;
const RUN = "e2e-generic-link";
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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Feature = { attributes: Record<string, string | number | null> };
type Link = { from: string; fromColumn: string; to: string; toColumn: string };

async function rowsOf(layer: string, where = "1=1"): Promise<Feature[]> {
  const q = new URLSearchParams({ where, outFields: "*", returnGeometry: "false", f: "json" });
  return ((await (await fetch(`${layer}/query?${q}`)).json()) as { features: Feature[] }).features;
}

/** 模擬サーバーに書く（テストの準備と後片付けだけ。ページは書かない）。 */
async function edit(layer: string, edits: { adds?: Feature[]; updates?: Feature[]; deletes?: number[] }): Promise<void> {
  const body = new URLSearchParams({ f: "json" });
  if (edits.adds) body.set("adds", JSON.stringify(edits.adds));
  if (edits.updates) body.set("updates", JSON.stringify(edits.updates));
  if (edits.deletes) body.set("deletes", edits.deletes.join(","));
  expect((await fetch(`${layer}/applyEdits`, { method: "POST", body })).ok).toBe(true);
}

/** 撮像依頼（名前 → 行）と、元の衛星・シリーズ（戻す）。 */
const requests = new Map<string, Feature>();
let images: string[] = [];

const dash = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string; text: string }[]; links: Link[] });
const loaded = (name: string) => page.waitForFunction((n) => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)[n]?.state === "done", name, { timeout: 60_000 });
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

/** データを足す（データの欄の「データを追加」と同じ: 読めたら自動でつなぐ）と、その一覧のパネル（link: 連動のしかた）。 */
async function addData(name: string, text: string, key: string, columns: string, link = "filter"): Promise<void> {
  await page.evaluate(([n, t, k]) => {
    const d = (window as unknown as Win).__analysis.dash;
    const l = d.layout.peek() as { data: unknown[]; links: unknown[] };
    d.setDataDefs([...l.data, { name: n, lang: "sql", text: t, key: k }], l.links);
  }, [name, text, key]);
  await loaded(name);
  await page.evaluate(([n, c, how]) => {
    const d = (window as unknown as Win).__analysis.dash;
    const p = d.blankPanel("table") as Record<string, unknown>;
    d.putPanel({ ...p, id: `t${n}`, data: n, title: n, build: null, link: how, text: `SELECT ${c} FROM "${n}" ORDER BY 1` });
  }, [name, columns, link]);
  await settled();
}

/** 一覧のパネルの今の答えの列 col（ほかのパネルの選択で絞ったもの）。 */
async function shown(name: string, col: string): Promise<unknown[]> {
  await settled();
  return page.evaluate(([n, c]) => {
    const a = ((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { columns: string[]; rows: unknown[][] } }>)[`t${n}`].answer!;
    return a.rows.map((r) => r[a.columns.indexOf(c)]);
  }, [name, col]).then((v) => v.map(String).sort());
}

/** 一覧のパネルで、列 col が values の行を選ぶ（空は選択を外す）。 */
async function choose(name: string, col: string, values: string[]): Promise<void> {
  await settled();
  await page.evaluate(([n, c, v]) => {
    const d = (window as unknown as Win).__analysis.dash;
    const p = (d.layout.peek() as { panels: { id: string }[] }).panels.find((x) => x.id === `t${n}`);
    const a = (d.results.peek() as Record<string, { answer: { columns: string[]; rows: unknown[][] } }>)[`t${n}`].answer;
    const at = a.columns.indexOf(c as string);
    const rows = a.rows.flatMap((r, i) => ((v as string[]).includes(String(r[at])) ? [i] : []));
    if (rows.length) d.selectRows(p, rows);
    else d.clearSelection(`t${n}`);
  }, [name, col, values] as const);
  await settled();
}
const clearAll = async () => {
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.clearSelection());
  await settled();
};

beforeAll(async () => {
  // 撮像依頼: 横須賀 = 衛星 2 つ（OX2 は OPT-X2 の別名）、木更津 = シリーズ SAR-Y だけ、浦賀水道 = 種別 SAR だけ
  for (const f of await rowsOf(LEDGER)) requests.set(String(f.attributes.REQ_NAME), f);
  const set = (name: string, attrs: Record<string, string>) => ({ attributes: { OBJECTID: requests.get(name)!.attributes.OBJECTID, ...attrs } });
  await edit(LEDGER, { updates: [set("横須賀 定点", { SATELLITES: "OPT-X1,OX2" }), set("木更津 臨時", { SERIES: "SAR-Y" })] });
  // 依頼の履歴: 横須賀は 1 枚目、木更津は 2 枚目の画像を撮像
  images = (await rowsOf(CATALOG)).map((f) => String(f.attributes.IMG_ID)).sort();
  const id = (name: string) => requests.get(name)!.attributes.REQ_ID;
  await edit(HISTORY, { adds: [
    { attributes: { RUN_ID: RUN, REQ_ID: id("横須賀 定点"), IMAGE_ID: images[0], CAPTURED: "撮像済み" } },
    { attributes: { RUN_ID: RUN, REQ_ID: id("木更津 臨時"), IMAGE_ID: images[1], CAPTURED: "撮像済み" } },
  ] });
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
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.create([], [{ name: "衛星", lang: "sql", text: "SELECT * FROM TBL_SATELLITE", key: "SAT_NAME" }]));
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.loadData(["衛星"]));
  await loaded("衛星");
  await page.evaluate(() => {
    const d = (window as unknown as Win).__analysis.dash;
    const p = d.blankPanel("table") as Record<string, unknown>;
    // 衛星・画像の一覧はほかの選択で絞らない（どの衛星・画像も選べるように）
    d.putPanel({ ...p, id: "t衛星", data: "衛星", title: "衛星", build: null, link: "none", text: 'SELECT SAT_NAME FROM "衛星" ORDER BY 1' });
  });
  await settled();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  // 戻す
  const back = [...requests.values()].map((f) => ({ attributes: { OBJECTID: f.attributes.OBJECTID, SATELLITES: f.attributes.SATELLITES, SERIES: f.attributes.SERIES } }));
  if (back.length) await edit(LEDGER, { updates: back });
  const added = (await rowsOf(HISTORY, `RUN_ID = '${RUN}'`)).map((f) => Number(f.attributes.OBJECTID));
  if (added.length) await edit(HISTORY, { deletes: added });
});

describe("MIKAGE の表を自動でつなぐ・並びの列・画像から依頼", () => {
  it("撮像依頼を足すと、衛星カタログの衛星名と依頼の衛星の並びでつなぐ", async () => {
    await addData("依頼", "SELECT REQ_ID, REQ_NAME, KIND, SERIES, SATELLITES, STATUS FROM TBL_IMAGING_REQUEST", "REQ_ID", "REQ_ID, REQ_NAME");
    await expect.poll(async () => (await dash()).links).toEqual([{ from: "依頼", fromColumn: "SATELLITES", to: "衛星", toColumn: "SAT_NAME" }]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["木更津 臨時", "横須賀 定点", "浦賀水道 夜間"].sort());
  });

  it("衛星を選ぶ → その衛星を指定した依頼（別名も）、シリーズだけの依頼はそのシリーズの衛星。種別だけの依頼は出さない", async () => {
    await choose("衛星", "SAT_NAME", ["OPT-X2"]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["横須賀 定点"]);
    await choose("衛星", "SAT_NAME", ["SAR-Y1"]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["木更津 臨時"]);
    await choose("衛星", "SAT_NAME", ["OPT-X1", "SAR-Y2"]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["木更津 臨時", "横須賀 定点"].sort());
    await clearAll();
  });

  it("画像を足すと衛星名でつなぎ、依頼とは依頼の履歴を足して画像 ID でたどる", async () => {
    await addData("画像", "SELECT * FROM TBL_IMAGE_CATALOG", "IMG_ID", "IMG_ID, SENSOR_NAME", "none");
    await expect.poll(async () => (await dash()).data.map((d) => d.name), { timeout: 60_000 }).toEqual(["衛星", "依頼", "画像", "依頼の履歴"]);
    await loaded("依頼の履歴");
    await expect.poll(async () => (await dash()).links, { timeout: 60_000 }).toEqual([
      { from: "依頼", fromColumn: "SATELLITES", to: "衛星", toColumn: "SAT_NAME" },
      { from: "画像", fromColumn: "SENSOR_NAME", to: "衛星", toColumn: "SAT_NAME" },
      { from: "依頼の履歴", fromColumn: "REQ_ID", to: "依頼", toColumn: "REQ_ID" },
      { from: "依頼の履歴", fromColumn: "IMAGE_ID", to: "画像", toColumn: "IMG_ID" },
    ]);
    // 画像で選ぶ → その画像を撮像した依頼（衛星を通る道ではなく、依頼の履歴）
    await choose("画像", "IMG_ID", [images[1]]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["木更津 臨時"]);
    await choose("画像", "IMG_ID", [images[0], images[1]]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["木更津 臨時", "横須賀 定点"].sort());
    // 衛星と画像を組み合わせる: 両方に合う依頼
    await choose("衛星", "SAT_NAME", ["OPT-X1"]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["横須賀 定点"]);
    await choose("衛星", "SAT_NAME", ["SAR-Y2"]);
    await expect.poll(() => shown("依頼", "REQ_NAME")).toEqual(["木更津 臨時"]);
    await clearAll();
  });

  it("書き込みなし・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
