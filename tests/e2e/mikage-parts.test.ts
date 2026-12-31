// ダッシュボードの MIKAGE の部品（2026-12-19）: 分類のツリー（木・段ごとのボタン・組織）と衛星（種別 ▸ シリーズ ▸ 衛星、
// 別名をまとめる）。MIKAGE の基礎情報（分類体系・個体・組織台帳と紐付け・衛星カタログ・衛星名の対応表）は模擬サーバーの
// サンプル（QGIS_SKYWATCH の mikage/core/training/sample.py）。データは件数を揃えた作りもの（SQL の WITH RECURSIVE）。
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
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

/** 72 行: 6 通りの種別（△△・□□ は個体 ID つき）、5 通りの衛星名（OX2・SY1 は別名、WV-3 はカタログにない）。 */
const DEMO = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 72)
SELECT i AS OBJECTID,
  CASE i % 6 WHEN 0 THEN '船舶 > 貨物船' WHEN 1 THEN '船舶 > 支援船 > 〇〇級' WHEN 2 THEN '船舶 > 支援船 > 〇〇級' WHEN 3 THEN '航空機 > 輸送機' WHEN 4 THEN '車両' ELSE '船舶 > 貨物船 > コンテナ船' END AS KIND,
  CASE i % 6 WHEN 1 THEN '00000000-0000-0000-0000-000000002328' WHEN 2 THEN '00000000-0000-0000-0000-000000002329' END AS MEMBER_ID,
  CASE i % 6 WHEN 1 THEN '△△' WHEN 2 THEN '□□' ELSE '対象物-' || i END AS OBJECT_NAME,
  printf('2026-12-%02d 10:00:00', 1 + i % 18) AS IMAGE_TIME,
  CASE i % 5 WHEN 0 THEN 'OPT-X1' WHEN 1 THEN 'OX2' WHEN 2 THEN 'SY1' WHEN 3 THEN 'SAR-Y2' ELSE 'WV-3' END AS SATELLITE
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
/** 表のパネル「観測」の行の数。 */
const tableRows = () => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const p = (d.layout.value as { panels: { id: string; title: string }[] }).panels.find((x) => x.title === "観測")!;
  return ((d.results.value as Record<string, { answer?: { rows: unknown[] } }>)[p.id]?.answer?.rows ?? []).length;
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

describe("MIKAGE の部品（分類のツリー・衛星）", () => {
  it("パネルを追加 ▸ MIKAGE: 列の見当つき（分類 KIND・個体 MEMBER_ID、衛星 SATELLITE）", async () => {
    await page.click("#dashAddPanel");
    expect(await page.locator("[role=menuitem].mikagePart").allTextContents()).toEqual(["分類のツリー", "衛星", "地域", "チーム・人", "イベント", "組織", "予定のカレンダー", "タイムライン（ガントチャート）", "撮像依頼の流れ（ファネル）", "基礎情報のカード", "天気アイコン", "MIKAGE の重ねるレイヤー", "衛星の位置", "衛星の状況", "画像のカード", "画像のクイックルック", "動静表", "個体・分類のカード", "観測記録の地図",
      "活動の推移（平常との差）", "いつもと違う動き", "2 時期の変化", "可動部"]);
    await page.click("[role=menuitem]:has-text('分類のツリー')");
    expect(await page.inputValue("select[aria-label=分類の列]")).toBe("KIND");
    expect(await page.inputValue("select[aria-label=個体の列]")).toBe("MEMBER_ID");
    expect(await page.inputValue("select[aria-label=分類の表示方法]")).toBe("tree");
    await page.click("#panelApply");
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('分類のツリー')");
    await page.selectOption("select[aria-label=分類の表示方法]", "levels");
    await page.fill("input[aria-label=題]", "分類（段ごと）");
    await page.click("#panelApply");
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:text-is('衛星')");
    expect(await page.inputValue("select[aria-label=衛星の列]")).toBe("SATELLITE");
    await page.click("#panelApply");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = d.blankPanel("table") as Record<string, unknown>;
      d.putPanel({ ...p, data: "観測", title: "観測", build: null, text: 'SELECT KIND, OBJECT_NAME, SATELLITE FROM "観測"' });
    });
    await page.waitForSelector("[role=tree][aria-label=分類] [role=treeitem]", { timeout: 60_000 });
    await settled();
    expect(await tableRows()).toBe(72);
  });

  it("分類の木: 分類体系の並び・段の名前・個体（艦名）・件数", async () => {
    expect(await treeRows("分類")).toEqual([
      "船舶［大分類］ 48", "貨物船［種別］ 24", "コンテナ船［級］ 12", "支援船［種別］ 24", "〇〇級［級］ 24", "△△［艦名］ 12", "□□［艦名］ 12", "航空機［大分類］ 12",
      "輸送機［種別］ 12", "車両 12",
    ]);
    // チェック: 支援船（とその下すべて）で絞る
    await page.click("[role=tree][aria-label=分類] [role=checkbox][aria-label=支援船]");
    await settled();
    expect(await tableRows()).toBe(24);
    expect((await selections()).map((s) => s.label)).toEqual(["分類 = 支援船"]);
    // 下の個体は選択中（上を外すまで個別に選べない）
    expect(await page.isDisabled("[role=tree][aria-label=分類] [role=checkbox][aria-label=△△]")).toBe(true);
    // 名前・別名で絞り込み（大文字・小文字を見ない: △△ の別名 Sankaku）
    await panel("分類").locator("input[aria-label='名前・別名で絞り込み']").fill("SANKAKU");
    expect(await panel("分類").locator(".treeRow").count()).toBe(4);
    await panel("分類").locator("input[aria-label='名前・別名で絞り込み']").fill("");
    await page.click("[role=tree][aria-label=分類] [role=checkbox][aria-label=支援船]");
    await settled();
    expect(await tableRows()).toBe(72);
  });

  it("組織: 選んだ組織（とその下）の分類・個体に絞り、データもその組織のものに", async () => {
    await panel("分類").locator(".orgPick").click();
    expect(await page.locator("[role=listbox] [role=option]").allInnerTexts()).toEqual(["すべて", "サンプル海軍", "第2支援群", "サンプル造船"]);
    // よみがなで（カタカナで打っても）
    await page.keyboard.type("ダイニ");
    expect(await page.locator("[role=listbox] [role=option]").allInnerTexts()).toEqual(["第2支援群"]);
    await page.keyboard.press("Enter");
    await settled();
    // 第2支援群の個体は □□ だけ
    expect(await tableRows()).toBe(12);
    expect((await selections()).map((s) => s.label)).toEqual(["分類 = 組織 第2支援群"]);
    expect(await treeRows("分類")).toEqual(["船舶［大分類］ 12/48", "支援船［種別］ 12/24", "〇〇級［級］ 12/24", "□□［艦名］ 12"]);
    await panel("分類").locator("button[aria-label=組織での絞り込みを解除]").click();
    await settled();
    expect(await tableRows()).toBe(72);
  });

  it("段ごとのボタン（観測記録ドックと同じ）: 押した段まで、押してあるボタンでその段から下を外す", async () => {
    const lv = panel("分類（段ごと）").locator(".levels");
    expect(await lv.locator(".levelCaption").allInnerTexts()).toEqual(["組織:", "大分類:"]);
    await lv.locator("button.levelChip:has-text('船舶')").click();
    await lv.locator("button.levelChip:has-text('支援船')").click();
    await lv.locator("button.levelChip:has-text('〇〇級')").click();
    expect(await lv.locator(".levelCaption").allInnerTexts()).toEqual(["組織:", "大分類:", "種別:", "級:", "艦名:"]);
    await lv.locator("button.levelChip:has-text('△△')").click();
    await settled();
    expect(await tableRows()).toBe(12);
    // 押してある支援船を押す: 支援船から下を外して船舶に
    await lv.locator("button.levelChip:has-text('支援船')").click();
    await settled();
    expect(await tableRows()).toBe(48);
    expect((await selections()).map((s) => s.label)).toEqual(["分類（段ごと） = 船舶"]);
    await lv.locator("button.levelChip:has-text('船舶')").click();
    await settled();
    expect(await selections()).toEqual([]);
    // 木で 2 つ選んだまま段ごとのボタンに変えた: ボタンに出ない残りを言う
    const setLook = (look: string) => page.evaluate((k) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { title: string; selector: object }[] }).panels.find((x) => x.title === "分類（段ごと）")!;
      d.putPanel({ ...p, selector: { ...p.selector, look: k } });
    }, look);
    await setLook("tree");
    for (const name of ["航空機", "船舶"]) await panel("分類（段ごと）").locator(`[role=checkbox][aria-label=${name}]`).click();
    await settled();
    await setLook("levels");
    expect(await panel("分類（段ごと）").textContent()).toMatch(/ほか (航空機|船舶) も選択中/);
    const pressed = panel("分類（段ごと）").locator(".levels button.levelChip[aria-pressed=true]").first();
    await pressed.click();
    await settled();
    expect(await selections()).toEqual([]);
  });

  it("衛星: 種別 ▸ 衛星シリーズ ▸ 衛星。別名（OX2・SY1）は衛星にまとめ、カタログにない値は別の枝", async () => {
    expect(await treeRows("衛星")).toEqual([
      "光学［種別］ 29", "OPT-X［衛星シリーズ］ 29", "OPT-X1［衛星］ 14", "OPT-X2［衛星］ 15", "SAR［種別］ 29", "SAR-Y［衛星シリーズ］ 29", "SAR-Y1［衛星］ 15", "SAR-Y2［衛星］ 14",
      "（衛星カタログにない） 14", "WV-3［衛星］ 14",
    ]);
    // SAR を選ぶと SY1（SAR-Y1 の別名）と SAR-Y2
    await panel("衛星").locator("[role=checkbox][aria-label=SAR]").click();
    await settled();
    expect(await tableRows()).toBe(29);
    const kinds = await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string; title: string }[] }).panels.find((x) => x.title === "観測")!;
      return [...new Set(((d.results.value as Record<string, { answer: { rows: unknown[][] } }>)[p.id].answer.rows).map((r) => r[2]))].sort();
    });
    expect(kinds).toEqual(["SAR-Y2", "SY1"]);
    // 共有のリンクの値に入り、開き直すと同じ選択
    expect((await selections()).map((s) => s.label)).toEqual(["衛星 = SAR"]);
    await panel("衛星").locator("[role=checkbox][aria-label=SAR]").click();
    await settled();
  });

  it("光学と IR の両方を積む衛星: 対応表の別名（OX2）の種別が IR なら、IR の下にも出し、その別名の画像だけを数えて絞る", async () => {
    const cfg = readFileSync(inject("config"), "utf8");
    const table = cfg.match(/"satelliteAliases":\s*\{[^}]*?"url":\s*"([^"]+)"/)![1];
    const ask = async (path: string, params: Record<string, string>) => (await fetch(`${table}/${path}`, { method: "POST", body: new URLSearchParams({ f: "json", ...params }) })).json();
    const { features, objectIdFieldName: oid = "OBJECTID" } = await ask("query", { where: "ALIAS = 'OX2'", outFields: "*" });
    const kind = (v: string | null) => ask("applyEdits", { updates: JSON.stringify([{ attributes: { [oid]: features[0].attributes[oid], SENSOR_TYPE: v } }]) });
    expect((await kind("IR")).updateResults[0].success).toBe(true);
    const first = page;
    try {
      page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
      await page.goto(first.url().split("#")[0]);
      await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
      await toView(page, "#viewDashboard");
      await page.evaluate((text) => (window as unknown as Win).__analysis.dash.create([], [{ name: "観測", lang: "sql", text, key: "OBJECTID" }]), DEMO);
      await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["観測"]?.state === "done", null, { timeout: 60_000 });
      await page.click("#dashAddPanel");
      await page.click("[role=menuitem]:text-is('衛星')");
      await page.click("#panelApply");
      // 衛星カタログ・対応表を読み終わるまで（それまではデータの値の一覧）
      await page.waitForSelector("[role=tree][aria-label=衛星] [role=checkbox][aria-label=光学]", { timeout: 60_000 });
      await settled();
      expect(await treeRows("衛星")).toEqual([
        "光学［種別］ 14", "OPT-X［衛星シリーズ］ 14", "OPT-X1［衛星］ 14", "SAR［種別］ 29", "SAR-Y［衛星シリーズ］ 29", "SAR-Y1［衛星］ 15", "SAR-Y2［衛星］ 14",
        "IR［種別］ 15", "OPT-X［衛星シリーズ］ 15", "OPT-X2［衛星］ 15", "（衛星カタログにない） 14", "WV-3［衛星］ 14",
      ]);
      await panel("衛星").locator("[role=checkbox][aria-label=OPT-X2]").click();
      await settled();
      expect(await selections()).toMatchObject([{ label: "衛星 = OPT-X2（IR）", where: `NAME_KEY("SATELLITE") IN ('ox2')` }]);
    } finally {
      await page.close();
      page = first;
      await kind(null);
    }
  });

  it("読むだけ・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
