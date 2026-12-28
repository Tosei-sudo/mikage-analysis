// 日次の計算の材料（2026-12-20）: ページが模擬サーバーを読んで作った材料（src/daily）を、MIKAGE が同じ日・同じ時刻・同じ保存先で
// 読んで作った材料と並べて、Web ツールと同じ計算（QGIS_SKYWATCH の day_tool.compute。tests/e2e/daily_check.py）に通す。
// ページの読み方が MIKAGE と同じなら、足りない読み込み（misses）はなく、部品の表示（view: 候補・採否・順・印）は同じ。
// 読んだもの（同じ問い合わせ・同じ件数）も比べる。ページは読むだけ（書き込みなし）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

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

type View = { text: string; stamp: string; cards: unknown[]; total: number; shown: number; counts: unknown };
interface Checked {
  mikage: { view: View; misses: string[] };
  page: { view: View; misses: string[] };
  onlyMikage: string[];
  onlyPage: string[];
  differ: string[];
  layers: { mikage: string[]; page: string[] };
}

/** MIKAGE の材料とページの材料を計算に通したもの。 */
function check(material: unknown): Promise<Checked> {
  return new Promise((ok, fail) => {
    const py = spawn(PYTHON, [join(__dirname, "daily_check.py")], { env: { ...process.env, MIKAGE_DIR: DIR }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    py.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    py.stderr.on("data", (b: Buffer) => { err += b.toString(); });
    py.on("exit", (code) => (code === 0 ? ok(JSON.parse(out) as Checked) : fail(new Error(`daily_check.py（${code}）: ${err}`))));
    py.stdin.end(JSON.stringify({ config: inject("config"), material }));
  });
}

const REQUESTS = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services/Requests/FeatureServer`;
/** 表に行を足す・消す（足した行の OBJECTID を返す）。 */
async function edit(layer: number, edits: { adds?: Record<string, unknown>[]; deletes?: number[] }): Promise<number[]> {
  const body = new URLSearchParams({ f: "json" });
  if (edits.adds) body.set("adds", JSON.stringify(edits.adds.map((attributes) => ({ attributes }))));
  if (edits.deletes) body.set("deletes", edits.deletes.join(","));
  const a = await (await fetch(`${REQUESTS}/${layer}/applyEdits`, { method: "POST", body })).json() as { addResults?: { objectId: number; success: boolean }[] };
  return (a.addResults ?? []).map((x) => {
    expect(x.success).toBe(true);
    return x.objectId;
  });
}

type Win = { __analysis: { S: { cfg: unknown }; daily(): Promise<{ makeMaterial(o: { day: string; now?: number }): Promise<unknown> }> } };

/** 日本時間の日（今日から n 日後）。 */
const jstDay = (n: number) => new Date(Date.now() + 9 * 3600_000 + n * 86400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** ページの材料と MIKAGE の材料が同じ計算になる（足りない読み込みも、片方だけの読み込みもない）。ページが読んだ条件を返す。 */
async function sameDay(day: string): Promise<string[]> {
  const material = await page.evaluate(async (day) => (await (window as unknown as Win).__analysis.daily()).makeMaterial({ day }), day) as {
    kind: string; made: { by: string }; day: string; satellites: unknown[]; reads: { answers: { url: string; where?: string }[] };
  };
  expect(material.kind).toBe("mikage-daily-material");
  expect(material.made.by).toBe("ページ");
  expect(material.satellites.length).toBeGreaterThan(0);
  const c = await check(material);
  expect(c.page.misses).toEqual([]);
  expect(c.onlyMikage).toEqual([]);
  expect(c.onlyPage).toEqual([]);
  expect(c.differ).toEqual([]);
  expect(c.page.view.text).toBe(c.mikage.view.text);
  expect(c.page.view.cards).toEqual(c.mikage.view.cards);
  expect(c.page.view.stamp).toBe(c.mikage.view.stamp);
  expect(c.page.view).toEqual(c.mikage.view);
  return material.reads.answers.map((a) => `${a.url.split("/").pop()} ${a.where ?? ""}`);
}

describe("日次の計算の材料", () => {
  for (const [label, n] of [["明日", 1], ["今日", 0], ["あさって", 2]] as const) {
    it(`${label}: ページの材料と MIKAGE の材料で計算が同じ（足りない読み込みなし）`, async () => {
      await sameDay(jstDay(n));
    });
  }

  it("今日・書き出し済みの行あり: その日の撮像の時刻も、MIKAGE と同じ条件で 1 回読む（過ぎたパスを採用しない）", async () => {
    const day = jstDay(0);
    const dayShots = `3 TARGET_DAY >= '${day}' AND TARGET_DAY <= '${day}'`;
    const got = await (await fetch(`${REQUESTS}/0/query?${new URLSearchParams({ where: "1=1", outFields: "*", returnGeometry: "false", f: "json" })}`)).json() as { features: { attributes: Record<string, string> }[] };
    const request = got.features[0].attributes;
    const row = { RUN_ID: "e2e", TARGET_DAY: day, REQ_ID: request.REQ_ID, REQ_NAME: request.REQ_NAME, SYSTEM: "OPT-X", RESULT: "採用", CAPTURED: "未判定", SHOT_ID: "e2e-shot" };
    const shots = await edit(3, { adds: [{ SHOT_ID: "e2e-shot", TARGET_DAY: day, REQ_ID: request.REQ_ID, PASS_TIME: Date.now() - 60_000, CAPTURED: "未判定" }] });
    // システムのない行だけなら、読まない
    const none = await edit(1, { adds: [{ ...row, SYSTEM: "" }] });
    try {
      expect(await sameDay(day)).not.toContain(dayShots);
      none.push(...await edit(1, { adds: [row] }));
      expect((await sameDay(day)).filter((x) => x === dayShots)).toEqual([dayShots]);
      expect(await sameDay(jstDay(1))).not.toContain(dayShots);
    } finally {
      await edit(1, { deletes: none });
      await edit(3, { deletes: shots });
    }
  });

  it("読むだけ（ArcGIS に書き込みを送らない）・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
