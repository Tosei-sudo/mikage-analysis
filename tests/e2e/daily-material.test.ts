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

describe("日次の計算の材料", () => {
  for (const [label, n] of [["明日", 1], ["今日", 0], ["あさって", 2]] as const) {
    it(`${label}: ページの材料と MIKAGE の材料で計算が同じ（足りない読み込みなし）`, async () => {
      const day = jstDay(n);
      const material = await page.evaluate(async (day) => (await (window as unknown as Win).__analysis.daily()).makeMaterial({ day }), day) as {
        kind: string; made: { by: string }; day: string; satellites: unknown[]; reads: { answers: unknown[] };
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
    });
  }

  it("読むだけ（ArcGIS に書き込みを送らない）・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
