// 表示の部品「MIKAGE と連動」（B1, 2026-12-20）: MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立て、
// QGIS の今は --qgis-now のファイル。聞かれるたびに読み直すので、ここで書き換える）から開いたダッシュボードで、
// MIKAGE で開いた画像・選んだ記録にダッシュボードの選択が付いてくる。止めている間は付いてこない。
// 同じ見出し（MIKAGE とのつながり）の「接続の状態」も。
import { spawn, type ChildProcess } from "node:child_process";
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
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
const tmp = mkdtempSync(join(tmpdir(), "mikage-follow-"));
const NOW = join(tmp, "qgis-now.json");

/** QGIS の今（観測記録の画像・選んだ記録・地図の範囲）。 */
function qgis(follow: { image?: { id: string; name?: string } | null; records?: { id: string; image?: string }[]; extent?: number[] | null }): void {
  writeFileSync(NOW, JSON.stringify({ follow: { image: null, records: [], extent: null, ...follow } }), "utf-8");
}

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), "--qgis-now", NOW], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Win = { __analysis: { S: { cfg: unknown }; sql: { tables: { value: { name: string; kind: string; url: string; roles: Record<string, string> }[] } }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Sel = { panel: string; data: string; dims: string[]; tuples: unknown[][]; label: string };
const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as Sel[]);
const followSel = async () => (await selections()).find((s) => s.label.startsWith("MIKAGE")) ?? null;

/** MIKAGE の表の最初の行の値（模擬サーバーを直接読む）。 */
async function firstValues(kind: string, roles: string[], n = 1): Promise<string[][]> {
  const t = (await page.evaluate((k) => (window as unknown as Win).__analysis.sql.tables.value.find((x) => x.kind === k), kind))!;
  const cols = roles.map((r) => t.roles[r]);
  const r = await fetch(`${t.url}/query?where=1%3D1&outFields=${cols.join(",")}&resultRecordCount=${n}&orderByFields=${cols[0]}&f=json`);
  return ((await r.json()) as { features: { attributes: Record<string, unknown> }[] }).features.map((f) => cols.map((c) => String(f.attributes[c])));
}

beforeAll(async () => {
  qgis({});
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  rmSync(tmp, { recursive: true, force: true });
});

describe("MIKAGE と連動", () => {
  it("パネルを追加 ▸ MIKAGE の表示: 連動の見出しに「MIKAGE と連動」", async () => {
    await page.click("#dashAddPanel");
    await expect.poll(() => page.locator(".mikageView").allTextContents()).toContain("MIKAGE と連動");
    await page.click("#addView-follow");
    await page.locator("section[data-kind=view] [data-part=follow] .followNow").waitFor({ timeout: 60_000 });
    expect(await page.locator("[data-part=follow] .followNow").innerText()).toContain("画像: なし");
    // 画像カタログを読むデータを足す
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string }[] });
    expect(l.data.map((d) => d.name)).toEqual(["画像"]);
  });

  it("MIKAGE で画像を開くと、その画像を選ぶ", async () => {
    const [[id]] = await firstValues("TBL_IMAGE_CATALOG", ["id"]);
    qgis({ image: { id, name: `画像 ${id}` }, extent: [139.6, 35.2, 139.8, 35.4] });
    await expect.poll(followSel, { timeout: 30_000 }).toMatchObject({ data: "画像", tuples: [[id]], label: `MIKAGE の画像 画像 ${id}` });
    expect(await page.locator("[data-part=follow] .followNow").innerText()).toContain(`画像: 画像 ${id}`);
  });

  it("観測記録で記録を選ぶと、観測記録のデータでその記録を選ぶ（選び終えると画像に戻る）", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const l = d.layout.peek() as { data: unknown[]; links: unknown[] };
      d.setDataDefs([...l.data, { name: "観測記録", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBS_ID" }], l.links);
    });
    const recs = await firstValues("TBL_OBSERVATION", ["id", "imageId"], 2);
    const [[imageId]] = await firstValues("TBL_IMAGE_CATALOG", ["id"]);
    qgis({ image: { id: imageId }, records: recs.map(([rid, img]) => ({ id: rid, image: img })) });
    await expect.poll(followSel, { timeout: 30_000 }).toMatchObject({ data: "観測記録", tuples: recs.map(([rid]) => [rid]), label: "MIKAGE で選んだ記録（2 件）" });
    qgis({ image: { id: imageId } });
    await expect.poll(async () => (await followSel())?.data, { timeout: 30_000 }).toBe("画像");
  });

  it("連動を止めている間は付いてこない。何も開いていなければ選択を外す", async () => {
    await page.click("[data-part=follow] button:has-text('連動を止める')");
    qgis({});
    await page.waitForTimeout(1500);
    expect((await followSel())?.data).toBe("画像");
    await page.click("[data-part=follow] button:has-text('連動を再開')");
    await expect.poll(followSel, { timeout: 30_000 }).toBeNull();
  });

  it("接続の状態: 設定ファイルの表ごとに、つながる（模擬サーバー）と最後の更新。悪いものが上", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-connections");
    const box = page.locator("section[data-kind=view] [data-part=connections]");
    await box.waitFor({ timeout: 60_000 });
    const n = await page.evaluate(() => new Set((window as unknown as Win).__analysis.sql.tables.value.map((t) => t.url)).size);
    await expect.poll(() => box.locator(".connRow[data-state=ok]").count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(n);
    expect(await box.locator(".connRow[data-state=down]").count()).toBe(0);
    expect(await box.locator(".connCounts [data-state=ok]").innerText()).toBe(`つながる ${await box.locator(".connRow").count()}`);
    expect(await box.locator(".connService").count()).toBeGreaterThan(1);
  });

  it("見るだけ（ArcGIS へ書かない）・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
