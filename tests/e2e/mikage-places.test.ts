// ダッシュボードの MIKAGE の部品（第 1 弾の残り、2026-12-19）: 地域（上位の地域別・管理番号リスト）・チーム・人・イベント（期間と
// 範囲）。基礎情報は模擬サーバーのサンプル（QGIS_SKYWATCH の mikage/core/training/sample.py: 東京湾 ▸ 横須賀港 ▸ 横須賀本港・
// 長浦港、チーム 第1班（root・yamada）・第2班（sato）、イベント 東京湾 船舶事故（2 日前から対応中、横須賀の範囲））。
import { spawn, type ChildProcess } from "node:child_process";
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

/** 60 行: 管理番号 5 通り（1 つは空）、点は横須賀のまわりの 35 通り、記録者 4 人（モックはチームにいない）、チーム 2 つと空、日は今日から 19 日前まで。 */
const DEMO = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
SELECT i AS OBJECTID, 'OBS-' || i AS OBS_ID,
  strftime('%Y-%m-%d 10:00:00', 'now', '-' || (i % 19) || ' days') AS IMAGE_TIME,
  CASE i % 5 WHEN 0 THEN 'NA-000001' WHEN 1 THEN 'NA-000101' WHEN 2 THEN 'NA-000102' WHEN 3 THEN 'NA-000103' ELSE NULL END AS NAMED_AREA_ID,
  printf('POINT (%.4f %.4f)', 139.70 + (i % 7) * 0.012, 35.27 + (i % 5) * 0.012) AS SHAPE,
  CASE i % 4 WHEN 0 THEN 'root' WHEN 1 THEN 'yamada' WHEN 2 THEN 'sato' ELSE 'モック' END AS OBSERVER,
  CASE i % 3 WHEN 0 THEN '第1班' WHEN 1 THEN '第2班' ELSE NULL END AS REQUEST_GROUP
FROM n`;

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
type Sel = { panel: string; label: string; where: string };

const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as Sel[]);
/** 表のパネル「観測」の行。 */
const tableRows = () => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const p = (d.layout.value as { panels: { id: string; title: string }[] }).panels.find((x) => x.title === "観測")!;
  return ((d.results.value as Record<string, { answer?: { rows: unknown[][] } }>)[p.id]?.answer?.rows ?? []);
});
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

beforeAll(async () => {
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
  await page.evaluate((text) => (window as unknown as Win).__analysis.dash.create([], [{ name: "観測", lang: "sql", text, key: "OBJECTID" }]), DEMO);
  await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["観測"]?.state === "done", null, { timeout: 60_000 });
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

const panel = (title: string) => page.locator(`section[data-panel][aria-label="${title}"]`);
/** 木の行（「名前［段の名前］ 件数」）。 */
const treeRows = (title: string) => panel(title).locator(".treeRow").evaluateAll((rows) => rows.map((r) => {
  const name = r.querySelector("button.min-w-0")!;
  const level = name.querySelector("span")?.textContent ?? "";
  const label = name.firstChild?.textContent ?? "";
  const count = r.lastElementChild?.textContent ?? "";
  return `${label}${level ? `［${level}］` : ""} ${count}`;
}));

describe("MIKAGE の部品（地域・チーム・人・イベント）", () => {
  it("パネルを追加 ▸ MIKAGE に 9 つ。列の見当（地域 NAMED_AREA_ID、チーム REQUEST_GROUP、イベントは紐付けの列 OBS_ID）", async () => {
    await page.click("#dashAddPanel");
    expect(await page.locator("[role=menuitem].mikagePart").allTextContents()).toEqual(["分類のツリー", "衛星", "地域", "チーム・人", "イベント", "組織", "予定のカレンダー", "タイムライン（ガントチャート）", "撮像依頼の流れ（ファネル）", "基礎情報のカード", "天気アイコン", "MIKAGE の重ねるレイヤー", "衛星の位置", "衛星の状況", "画像のカード", "画像のクイックルック", "動静表", "個体・分類のカード", "観測記録の地図",
      "活動の推移（平常との差）", "いつもと違う動き", "2 時期の変化", "可動部"]);
    await page.click("[role=menuitem]:has-text('地域')");
    expect(await page.inputValue("select[aria-label=地域の列]")).toBe("NAMED_AREA_ID");
    expect(await page.inputValue("select[aria-label=地域の列の内容]")).toBe("id");
    await page.click("#panelApply");
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('チーム・人')");
    expect(await page.inputValue("select[aria-label=チーム・人の列]")).toBe("REQUEST_GROUP");
    // 人の列を選ぶと「人」に
    await page.selectOption("select[aria-label=チーム・人の列]", "OBSERVER");
    expect(await page.inputValue("select[aria-label=チーム・人の列の内容]")).toBe("person");
    await page.click("#panelApply");
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('イベント')");
    expect(await page.inputValue("select[aria-label=紐付けの列]")).toBe("OBS_ID");
    await page.selectOption("select[aria-label=イベントの絞り込み方法]", "period");
    expect(await page.inputValue("select[aria-label=日時の列]")).toBe("IMAGE_TIME");
    expect(await page.inputValue("select[aria-label=形の列]")).toBe("SHAPE");
    await page.click("#panelApply");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = d.blankPanel("table") as Record<string, unknown>;
      d.putPanel({ ...p, data: "観測", title: "観測", build: null, text: 'SELECT OBS_ID, NAMED_AREA_ID, OBSERVER, IMAGE_TIME, SHAPE FROM "観測"' });
    });
    await page.waitForSelector("[role=tree][aria-label=地域] [role=treeitem]", { timeout: 60_000 });
    await settled();
    // 名前の表（地域・チーム・イベント）を読み終えるまで、木は番号で出ている（「…の読み込み中…」）
    await page.waitForFunction(() => ![...document.querySelectorAll("section[data-panel]")].some((x) => x.textContent?.includes("の読み込み中…")), null, { timeout: 60_000 });
    expect((await tableRows()).length).toBe(60);
  });

  it("地域: 上位の地域 ▸ 地域（国が 1 つなら国の段なし）。上の地域を選ぶと下の地域も", async () => {
    expect(await treeRows("地域")).toEqual(["東京湾［海域］ 48", "横須賀港［港］ 36", "長浦港［地域］ 12", "横須賀本港［施設］ 12", "（空） 12"]);
    await panel("地域").locator("[role=checkbox][aria-label=横須賀港]").click();
    await settled();
    expect((await tableRows()).length).toBe(36);
    expect((await selections()).map((s) => s.label)).toEqual(["地域 = 横須賀港"]);
    await panel("地域").locator("[role=checkbox][aria-label=横須賀港]").click();
    await settled();
  });

  it("管理番号リスト: 選ぶとリストの地域だけ（木もデータも）", async () => {
    await panel("地域").locator(".listPick").click();
    const options = await page.locator("[role=listbox] [role=option]").allInnerTexts();
    expect(options[0]).toBe("すべて");
    expect(options.some((o) => o.startsWith("横須賀の定点"))).toBe(true);
    await page.keyboard.type("定点");
    await page.keyboard.press("Enter");
    await settled();
    // 横須賀港・横須賀本港・長浦港（NA-000101〜103）
    expect((await tableRows()).length).toBe(36);
    expect(await treeRows("地域")).toEqual(["横須賀港［港］ 36", "長浦港［地域］ 12", "横須賀本港［施設］ 12"]);
    expect((await selections()).map((s) => s.label)).toEqual(["地域 = リスト 横須賀の定点"]);
    await panel("地域").locator("button[aria-label=リストでの絞り込みを解除]").click();
    await settled();
    expect((await tableRows()).length).toBe(60);
  });

  it("チーム・人（人の列）: チーム ▸ 人、どのチームにもいない人は別の枝。チームを選ぶとメンバーの記録", async () => {
    expect(await treeRows("チーム・人")).toEqual([
      "自分（root）［人］ 15", "第1班［チーム］ 30", "root［人］ 15", "yamada［人］ 15", "第2班［チーム］ 15", "sato［人］ 15", "（どのチームにもいない） 15", "モック［人］ 15",
    ]);
    await panel("チーム・人").locator("[role=checkbox][aria-label=第1班]").click();
    await settled();
    const rows = await tableRows();
    expect(rows.length).toBe(30);
    expect([...new Set(rows.map((r) => r[2]))].sort()).toEqual(["root", "yamada"]);
    await panel("チーム・人").locator("[role=checkbox][aria-label=第1班]").click();
    await settled();
  });

  it("イベント（期間と範囲）: 種別 ▸ イベント、対応中の印。選ぶと期間の中で範囲と重なる記録", async () => {
    const rows = await treeRows("イベント");
    expect(rows.map((r) => r.replace(/ \d+$/, ""))).toEqual(["事故［種別］", "東京湾 船舶事故（サンプル）［イベント］"]);
    expect(await panel("イベント").locator(".treeRow").nth(1).innerText()).toContain("対応中");
    const n = Number(rows[1].match(/(\d+)$/)![1]);
    expect(n).toBeGreaterThan(0);
    await panel("イベント").locator("[role=checkbox][aria-label='東京湾 船舶事故（サンプル）']").click();
    await settled();
    expect((await tableRows()).length).toBe(n);
    expect((await selections()).map((s) => s.label)).toEqual(["イベント = 東京湾 船舶事故（サンプル）"]);
    await panel("イベント").locator("[role=checkbox][aria-label='東京湾 船舶事故（サンプル）']").click();
    await settled();
  });

  it("読むだけ・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
