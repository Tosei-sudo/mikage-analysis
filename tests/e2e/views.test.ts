// そのほかの表（設定ファイルの analysisTables）: データベースのビューを公開したサービスを書くと、中のレイヤーと表が
// SQL とダッシュボードの表になる（名前はサービスでのレイヤーの名前、所有者「MIKAGE.」は外す）。MIKAGE が通すのは
// そのサービスの情報と、中のレイヤーの情報・query だけ。ビューのサービスは別の模擬サーバー（ビューだけを定義）で立てる。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const VIEW_PORT = Number(process.env.MOCK_VIEW_PORT || 8792);
const SERVICE = `http://127.0.0.1:${VIEW_PORT}/arcgis/rest/services/MIKAGE_DASHBOARD/FeatureServer`;
let browser: Browser;
let page: Page;
let views: ChildProcess;
let server: ChildProcess;
let tmp = "";
const errors: string[] = [];
/** ArcGIS への要求のうち読み取りでないもの。 */
const writes: string[] = [];
/** ページが読んだ ArcGIS の URL（直接と、MIKAGE に頼んだもの）。 */
const asked: string[] = [];

// ビュー 2 本（集計の表・点のレイヤー）と、グループのレイヤー（表にしない）
const DEFINITION = {
  services: [{
    name: "MIKAGE_DASHBOARD",
    layers: [
      { id: 0, name: "MIKAGE.VW_KIND_DAY", fields: { DAY: "date", KIND: "string", N: "integer" },
        features: [
          { attributes: { DAY: "2026-12-01T00:00:00Z", KIND: "船", N: 3 } },
          { attributes: { DAY: "2026-12-01T00:00:00Z", KIND: "車", N: 1 } },
          { attributes: { DAY: "2026-12-02T00:00:00Z", KIND: "船", N: 4 } },
        ] },
      { id: 1, name: "VW_PLACE_LAST", geometryType: "point", fields: { PLACE: "string", LAST_DAYS: "integer" },
        features: [
          { attributes: { PLACE: "横須賀本港", LAST_DAYS: 2 }, geometry: { x: 139.67, y: 35.28 } },
          { attributes: { PLACE: "東京湾", LAST_DAYS: 40 }, geometry: { x: 139.8, y: 35.5 } },
        ] },
    ],
  }],
};

async function waitFor(url: string, ms: number) {
  const end = Date.now() + ms;
  for (;;) {
    try { if ((await fetch(url)).ok) return; } catch { /* まだ */ }
    if (Date.now() > end) throw new Error(`${url} が ${ms / 1000} 秒で立たない`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/** 模擬サーバーの設定ファイルに analysisTables（ビューのサービス・書き方の誤り 1 つ）を足したもの。 */
function config(): string {
  const out = join(tmp, "config.views.jsonc");
  const code = `import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nc["analysisTables"] = [sys.argv[3] + "/", sys.argv[3] + "/query"]\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), out, SERVICE], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(cfg: string): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", cfg], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Win = { __analysis: { S: { cfg: { problems: { text: string; level: string }[] } | null }; sql: Record<string, { value: unknown }>; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };

async function runSql(text: string): Promise<{ error: string; columns: string[]; rows: unknown[][] }> {
  await toView(page, "#viewSql");
  await page.fill(".editor textarea", text);
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
  return page.evaluate(() => {
    const s = (window as unknown as Win).__analysis.sql;
    const r = s.result.value as { columns: { name: string }[]; rows: unknown[][] } | null;
    return { error: s.error.value as string, columns: r?.columns.map((c) => c.name) ?? [], rows: r?.rows ?? [] };
  });
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-views-"));
  const def = join(tmp, "views.json");
  writeFileSync(def, JSON.stringify(DEFINITION));
  views = spawn(PYTHON, [join(DIR, "scripts", "mock_esri", "mock_esri.py"), "--data", join(tmp, "data"), "--port", String(VIEW_PORT), "--reset", "--empty", "--services", def, "--quiet"], { stdio: ["ignore", "ignore", "inherit"] });
  await waitFor(`${SERVICE}?f=json`, 30_000);
  const url = await start(config());
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const write = notARead(r);
    if (write) writes.push(write);
    if (/\/(FeatureServer|MapServer)(\/|$|\?)/.test(r.url())) asked.push(r.url().split("?")[0]);
    const m = r.url().endsWith("mikage/esri") ? /"url":"([^"]+)"/.exec(r.postData() ?? "") : null;
    if (m) asked.push(m[1]);
  });
  await page.goto(url);
  // 表の一覧ができるまで（サービスの中を聞いてから作る）
  await page.waitForFunction(() => ((window as unknown as Win).__analysis?.sql.tables.value as unknown[] | undefined)?.length, null, { timeout: 60_000 });
}, 90_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
  views?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("そのほかの表（analysisTables）", () => {
  it("サービスの中のビューが、レイヤーの名前の表として MIKAGE の表のあとに並ぶ（グループ・ラスターは除く）", async () => {
    const tables = await page.evaluate(() => ((window as unknown as Win).__analysis.sql.tables.value as { name: string; title: string; extra?: boolean; kind: string }[])
      .map((t) => ({ name: t.name, title: t.title, extra: Boolean(t.extra), kind: t.kind })));
    expect(tables.filter((t) => t.extra)).toEqual([
      { name: "VW_KIND_DAY", title: "MIKAGE.VW_KIND_DAY（MIKAGE_DASHBOARD）", extra: true, kind: "" },
      { name: "VW_PLACE_LAST", title: "VW_PLACE_LAST（MIKAGE_DASHBOARD）", extra: true, kind: "" },
    ]);
    // MIKAGE の表が先
    expect(tables.findIndex((t) => t.extra)).toBeGreaterThan(tables.findIndex((t) => t.name === "TBL_OBSERVATION"));
    // 書き方の誤り（サービス全体の query）は注意に
    const problems = await page.evaluate(() => (window as unknown as Win).__analysis.S.cfg!.problems);
    expect(problems.some((p) => p.level === "warn" && p.text.startsWith("analysisTables[1]"))).toBe(true);
    // 表の一覧の「そのほかの表」
    await toView(page, "#viewSql");
    await page.waitForSelector(".sqlNav");
    expect(await page.locator(".sqlNav h3").allTextContents()).toContain("そのほかの表（2）");
    expect(await page.locator(".sqlNav").textContent()).toContain("MIKAGE.VW_KIND_DAY（MIKAGE_DASHBOARD）");
  });

  it("SQL でビューを集計し、MIKAGE の表と並べて使える（読み込みは直接でも MIKAGE 経由でも読み取りだけ）", async () => {
    const r = await runSql("SELECT KIND, SUM(N) AS N, MIN(DAY) AS FIRST_DAY FROM VW_KIND_DAY GROUP BY KIND ORDER BY N DESC");
    expect(r.error).toBe("");
    expect(r.rows.map((x) => [x[0], Number(x[1])])).toEqual([["船", 7], ["車", 1]]);
    // 日時は日時の列（時刻の表示、日本時間）
    expect(String(r.rows[0][2])).toBe("2026-12-01 09:00:00");
    const both = await runSql("SELECT (SELECT COUNT(*) FROM VW_PLACE_LAST) AS PLACES, (SELECT COUNT(*) FROM TBL_OBSERVATION) > 0 AS HAS_OBS");
    expect(both.error).toBe("");
    expect(both.rows.map((x) => x.map(Number))).toEqual([[2, 1]]);
    const shape = await runSql("SELECT PLACE, SHAPE FROM VW_PLACE_LAST WHERE LAST_DAYS > 30");
    expect(shape.error).toBe("");
    expect(shape.rows).toEqual([["東京湾", expect.stringMatching(/^POINT ?\(139\.8 35\.5\)$/)]]);
    expect(writes).toEqual([]);
    // 頼んだのはサービスの情報と、中のレイヤーの情報・query だけ
    expect(asked.filter((u) => u.startsWith(SERVICE)).every((u) => u === SERVICE || /\/FeatureServer\/\d+(\/query)?$/.test(u))).toBe(true);
    expect(asked).toContain(SERVICE);
  });

  it("ダッシュボードのデータとパネルにも使える", async () => {
    await toView(page, "#viewDashboard");
    await page.click("#dashNew");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setDataDefs([{ name: "種類ごと", lang: "sql", text: "SELECT DAY, KIND, N FROM VW_KIND_DAY", key: "", time: "-" }], []);
      d.putPanel({ ...(d.blankPanel("number") as object), id: "v1", title: "合計", data: "", build: null, text: "SELECT SUM(N) AS 合計 FROM VW_KIND_DAY", number: { value: "合計", reference: "", unit: "件" } });
    });
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).some((x) => x.state === "done"), null, { timeout: 60_000 });
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>).v1?.state === "done", null, { timeout: 60_000 });
    const v1 = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { rows: unknown[][] }; error?: string }>).v1);
    expect(v1.error ?? "").toBe("");
    expect(Number(v1.answer!.rows[0][0])).toBe(8);
    const data = await page.evaluate(() => (window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string; rows?: number; error?: string }>);
    expect(data["種類ごと"].state).toBe("done");
    expect(errors).toEqual([]);
  });
});
