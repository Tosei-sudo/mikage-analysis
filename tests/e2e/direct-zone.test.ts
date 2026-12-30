// 日時の時間帯の直しのある表も直接（2026-12-22 tsudo「Webから画像カタログの検索とか、タイムゾーン変換があるやつ、今ミカゲ経由
// だけどこれ直接できない？」）: 設定ファイルの timeZones で画像カタログの日時を日本時間の時計と決め、MIKAGE（analysis_server）から
// 開く。ページが直接読んで直した答えが、MIKAGE が直した答え（analysisDirect false）と同じで、直しのないときとは違うこと。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { signTitle, toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const ALL = "SELECT IMG_ID, ACQ_TIME FROM TBL_IMAGE_CATALOG ORDER BY IMG_ID";
/** 日付で絞る SQL（ArcGIS には 1 日広い UTC の 00:00 で聞き、細かくはページで絞る）。 */
const since = (day: string) => `SELECT IMG_ID, ACQ_TIME FROM TBL_IMAGE_CATALOG WHERE ACQ_TIME >= '${day}' ORDER BY IMG_ID`;
let browser: Browser;
let tmp = "";

/** 模擬サーバーの設定ファイルに、画像カタログの時間帯（Asia/Tokyo）と analysisDirect を足したもの。 */
function config(name: string, zone: boolean, direct: boolean): string {
  const out = join(tmp, name);
  const code = `import json, re, sys
from mikage.core.config import load_jsonc
c = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())
if sys.argv[3] == "1":
    c["timeZones"] = [{"match": re.escape(c["imageCatalogs"][0]["url"].split("/FeatureServer")[0]), "timeZone": "Asia/Tokyo"}]
c["analysisDirect"] = sys.argv[4] == "1"
json.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), out, zone ? "1" : "0", direct ? "1" : "0"], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(cfg: string): Promise<{ server: ChildProcess; url: string }> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", cfg], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok({ server, url: m[0] });
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

interface Run {
  /** SQL ごとの答えの行。 */
  rows: string[][][];
  /** ページが直接カタログへ送った query の where。 */
  where: string[];
  /** MIKAGE を通した読み込みの URL。 */
  via: string[];
  title: string;
}

/** 設定ファイルで MIKAGE から開き、SQL で画像カタログを読む（時刻の表示は日本時間）。 */
async function run(cfg: string, sqls: string[]): Promise<Run> {
  const { server, url } = await start(cfg);
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  const where: string[] = [];
  const via: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (/\/Catalog\/FeatureServer\/0\/query$/.test(r.url())) where.push(new URLSearchParams(r.postData() ?? "").get("where") ?? "");
    if (r.url().endsWith("/mikage/esri")) via.push(String(JSON.parse(r.postData() ?? "{}").url ?? ""));
  });
  try {
    await page.goto(url);
    await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
    await page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
    await toView(page, "#viewSql");
    await page.waitForSelector(".sqlNav");
    const rows: string[][][] = [];
    for (const sql of sqls) {
      await page.fill(".editor textarea", sql);
      await page.click(".sqlBar button.primary");
      await page.waitForTimeout(100);
      await page.waitForFunction(() => !(window as unknown as { __analysis: { sql: { running: { value: boolean } } } }).__analysis.sql.running.value, null, { timeout: 60_000 });
      const r = await page.evaluate(() => {
        const s = (window as unknown as { __analysis: { sql: Record<string, { value: unknown }> } }).__analysis.sql;
        return { error: s.error.value as string, rows: (s.result.value as { rows: unknown[][] } | null)?.rows ?? [] };
      });
      expect(r.error).toBe("");
      rows.push(r.rows.map((x) => x.map(String)));
    }
    expect(errors).toEqual([]);
    return { rows, where, via, title: await signTitle(page) };
  } finally {
    await page.close();
    server.kill();
  }
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-zone-"));
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const H = 3_600_000;
/** 表示の日時の文字（日本時間、"2026-12-17 01:42:00"）を、その時計のミリ秒に。 */
const clockMs = (text: string) => Date.parse(text.replace(" ", "T") + "Z");
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

describe("時間帯の直しのある表も直接", () => {
  it("ページが直して直接読んだ答え＝MIKAGE が直した答え（直しのないときとは 9 時間ずれる）", async () => {
    // 見本の画像 ID は ArcGIS に入っている時計（"SARY1_20261216_2048"）。日本時間の時計と決めたので、表示はその時計のまま
    const plain = await run(config("plain.json", false, true), [ALL]);
    const sar = plain.rows[0].find((r) => r[0].startsWith("SARY1_"))!;
    const raw = Date.parse(sar[0].replace(/^.*_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})$/, "$1-$2-$3T$4:$5:00Z"));
    // その画像は UTC の 20 時台: 日本時間では翌日。直しがあれば前の日（翌日から絞ると外れる）、なければ翌日（入る）
    const day = ymd(raw + 24 * H);
    const sqls = [ALL, since(day)];
    const direct = await run(config("zone-direct.json", true, true), sqls);
    const viaMikage = await run(config("zone-via.json", true, false), sqls);
    const plainSince = await run(config("plain.json", false, true), [since(day)]);

    // 直接: カタログは MIKAGE を通さない。MIKAGE 経由（analysisDirect false）は MIKAGE が直す
    expect(direct.via.filter((u) => u.includes("/Catalog/"))).toEqual([]);
    expect(direct.title).not.toContain("MIKAGE 経由");
    expect(viaMikage.via.some((u) => u.includes("/Catalog/"))).toBe(true);
    // 答えは MIKAGE が直したものと同じ
    expect(direct.rows[0].length).toBe(plain.rows[0].length);
    expect(direct.rows).toEqual(viaMikage.rows);
    // 表示は ArcGIS の時計のまま（画像 ID と同じ）。直しのないときは 9 時間あと
    for (const [id, at] of direct.rows[0]) {
      expect(id.slice(-13)).toBe(at.slice(0, 16).replace(/[-:]/g, "").replace(" ", "_"));
      expect(clockMs(plain.rows[0].find((r) => r[0] === id)![1]) - clockMs(at)).toBe(9 * H);
    }
    // 送る条件の日時をサービスの時計（日本時間）に: 前の日の UTC 00:00 → 09:00
    const before = ymd(raw);
    expect(direct.where.some((w) => w.includes(`TIMESTAMP '${before} 09:00:00'`))).toBe(true);
    expect(plainSince.where.some((w) => w.includes(`TIMESTAMP '${before} 00:00:00'`))).toBe(true);
    expect(direct.rows[1].map((r) => r[0])).not.toContain(sar[0]);
    expect(plainSince.rows[0].map((r) => r[0])).toContain(sar[0]);
  });
});
