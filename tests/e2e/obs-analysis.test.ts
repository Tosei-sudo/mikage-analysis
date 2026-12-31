// 観測記録の分析のパネル（2026-12-20）: 活動の推移（平常との差）・いつもと違う動き・2 時期の変化・可動部。
// どれも「パネルを追加 ▸ MIKAGE」から足し、押すとその記録を選ぶ。可動部は MIKAGE の表（観測記録の可動部・分類体系の平面図）を読む
// （テストの準備で模擬サーバーに可動部と平面図を書き、終わったら戻す。ページは読むだけ）。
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
const PARTS = `${REST}/Observations/FeatureServer/4`;
const TAXONOMY = `${REST}/Observations/FeatureServer/1`;
const MEMBERS = `${REST}/Observations/FeatureServer/3`;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];

/**
 * mikage-obs.test.ts と同じ 8 個体 × 30 日に、3 つの個体を足す: さまよい丸（毎日同じ港、今日だけ約 23 km 先）・
 * るすばん丸（9 日前から記録なし）・あたらし丸（3 日前から）。
 */
const DEMO = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 239),
e(j) AS (SELECT 0 UNION ALL SELECT j + 1 FROM e WHERE j < 29),
v AS (SELECT i, i % 8 + 1 AS k, i / 8 AS d FROM n)
SELECT i + 1 AS OBJECTID, 'OBS-' || (i + 1) AS OBS_ID,
  CASE WHEN k <= 5 THEN 'M-' || k END AS MEMBER_ID,
  'T-' || k AS OBJECT_ID,
  CASE k WHEN 1 THEN 'あさひ丸' WHEN 2 THEN 'しらせ' WHEN 3 THEN '第三海洋丸' WHEN 4 THEN 'はやぶさ' WHEN 5 THEN 'みずほ' WHEN 6 THEN '貨物船-6' WHEN 7 THEN '支援船-7' ELSE '哨戒機-8' END AS OBJECT_NAME,
  CASE WHEN k IN (1, 3, 6) THEN '船舶 > 貨物船' WHEN k IN (2, 5, 7) THEN '船舶 > 支援船' ELSE '航空機 > 哨戒機' END AS KIND,
  strftime('%Y-%m-%d 10:00:00', 'now', '-' || (29 - d) || ' days') AS IMAGE_TIME,
  CASE WHEN d % 9 = k % 9 THEN NULL WHEN (d + 2 * k) % 7 IN (5, 6) THEN 0 ELSE 1 END AS PRESENT,
  CASE WHEN d % 9 = k % 9 THEN '雲' END AS UNSEEN_REASON,
  CASE WHEN d % 9 = k % 9 OR (d + 2 * k) % 7 IN (5, 6) THEN NULL WHEN (d + k) % 3 = 1 THEN '停泊' WHEN (d + k) % 3 = 2 THEN '航行' ELSE '荷役' END AS ACTIVITY,
  printf('POINT (%.5f %.5f)', 139.65 + (k % 4) * 0.006 + (d % 5) * 0.0004, 35.29 + (k / 4) * 0.005 + (d % 3) * 0.0003) AS SHAPE
FROM v WHERE (d + k) % 3 != 0
UNION ALL
SELECT 1000 + j, 'OBS-W' || j, NULL, 'T-W', 'さまよい丸', '船舶 > 貨物船', strftime('%Y-%m-%d 09:00:00', 'now', '-' || (29 - j) || ' days'), 1, NULL, '停泊',
  CASE WHEN j = 29 THEN 'POINT (139.95 35.3)' ELSE printf('POINT (%.5f 35.3)', 139.7 + (j % 3) * 0.0005) END
FROM e
UNION ALL
SELECT 2000 + j, 'OBS-R' || j, NULL, 'T-R', 'るすばん丸', '船舶 > 支援船', strftime('%Y-%m-%d 09:00:00', 'now', '-' || (29 - j) || ' days'), 1, NULL, '停泊', 'POINT (139.66 35.29)'
FROM e WHERE j <= 20
UNION ALL
SELECT 3000 + j, 'OBS-N' || j, NULL, 'T-N', 'あたらし丸', '船舶 > 支援船', strftime('%Y-%m-%d 09:00:00', 'now', '-' || (29 - j) || ' days'), 1, NULL, '航行', 'POINT (139.67 35.29)'
FROM e WHERE j >= 27`;

/** あさひ丸（k = 1）と第三海洋丸（k = 3）の在の記録の OBS_ID と日（d: 0 が 29 日前）。 */
function cargoSeen(): { id: string; k: number; d: number }[] {
  const out: { id: string; k: number; d: number }[] = [];
  for (let d = 0; d < 30; d++) {
    for (const k of [1, 3]) {
      if ((d + k) % 3 === 0 || d % 9 === k % 9 || [5, 6].includes((d + 2 * k) % 7)) continue;
      out.push({ id: `OBS-${d * 8 + k}`, k, d });
    }
  }
  return out;
}

type Feature = { attributes: Record<string, string | number | null> };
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

const PLAN = JSON.stringify({ outline: [[0, 0], [300, 0], [300, 100], [0, 100]], parts: [
  { id: "hatch", name: "ハッチ", states: ["開", "閉"], at: [100, 20, 60, 60] },
  { id: "crane", name: "クレーン", shape: "turn", at: [220, 50, 60] },
  { id: "gantry", name: "門型クレーン", shape: "rail", at: [20, 90, 220, 90], length: 200, stops: [["格納位置", 0]] },
] });
/** 第三海洋丸だけの平面図（分類の写しから、2 つのクレーンをなくしてサイドランプを足したもの）。 */
const OWN_PLAN = JSON.stringify({ outline: [[0, 0], [300, 0], [300, 100], [0, 100]], parts: [
  { id: "hatch", name: "ハッチ", states: ["開", "閉"], at: [120, 20, 60, 60] },
  { id: "side", name: "サイドランプ", states: ["開", "閉"], at: [60, 0, 30, 10] },
] });
const OWN_ID = "e2e-member-plan";
let planRow: Feature | null = null;
let addedParts: number[] = [];

async function seedParts() {
  planRow = (await rowsOf(TAXONOMY, "PATH = '船舶 > 貨物船'"))[0];
  expect(planRow).toBeTruthy();
  await edit(TAXONOMY, { updates: [{ attributes: { OBJECTID: planRow.attributes.OBJECTID, PART_PLAN: PLAN } }] });
  await edit(MEMBERS, { adds: [{ attributes: { MEMBER_ID: OWN_ID, CLASS_PATH: "船舶 > 貨物船", MEMBER_NAME: "第三海洋丸", ALIASES: "", PART_PLAN: OWN_PLAN } }] });
  // ハッチ: 20 日目までは閉、そのあと開（あさひ丸は最後の記録でまた閉）。クレーン: あさひ丸の最後の記録で右 90°
  const seen = cargoSeen();
  const last1 = seen.filter((x) => x.k === 1).at(-1)!;
  const adds: Feature[] = [];
  for (const x of seen) {
    const state = x === last1 ? "閉" : x.d < 20 ? "閉" : "開";
    adds.push({ attributes: { OBS_ID: x.id, PART_ID: "hatch", PART_NAME: "ハッチ", PART_STATE: state, PART_ANGLE: null, PART_VALUE: null } });
    if (x.k === 1) adds.push({ attributes: { OBS_ID: x.id, PART_ID: "gantry", PART_NAME: "門型クレーン", PART_POS: x === last1 ? 65 : 0 } });
    if (x.k === 1) adds.push({ attributes: { OBS_ID: x.id, PART_ID: "crane", PART_NAME: "クレーン", PART_STATE: null, PART_ANGLE: x === last1 ? 90 : 0, PART_VALUE: null } });
  }
  await edit(PARTS, { adds });
  addedParts = (await rowsOf(PARTS, "OBS_ID LIKE 'OBS-%'")).map((f) => Number(f.attributes.OBJECTID));
  expect(addedParts.length).toBe(adds.length);
}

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
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const panel = (title: string) => page.locator(`section[data-panel][aria-label="${title}"]`);
async function clear() {
  await page.click("text=すべて解除");
  await settled();
}

beforeAll(async () => {
  await seedParts();
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.evaluate((text) => (window as unknown as Win).__analysis.dash.create([], [{ name: "観測", lang: "sql", text, key: "OBS_ID" }]), DEMO);
  await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["観測"]?.state === "done", null, { timeout: 60_000 });
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  if (addedParts.length) await edit(PARTS, { deletes: addedParts });
  const own = (await rowsOf(MEMBERS, `MEMBER_ID = '${OWN_ID}'`)).map((f) => Number(f.attributes.OBJECTID));
  if (own.length) await edit(MEMBERS, { deletes: own });
  if (planRow) await edit(TAXONOMY, { updates: [{ attributes: { OBJECTID: planRow.attributes.OBJECTID, PART_PLAN: planRow.attributes.PART_PLAN ?? null } }] });
});

describe("観測記録の分析のパネル（活動の推移・いつもと違う動き・2 時期の変化・可動部）", () => {
  it("パネルを追加 ▸ MIKAGE から 4 つを足す", async () => {
    for (const label of ["活動の推移（平常との差）", "いつもと違う動き", "2 時期の変化", "可動部"]) {
      await page.click("#dashAddPanel");
      await page.click(`[role=menuitem].mikagePart:has-text('${label}')`);
      await page.click("#panelApply");
    }
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = false; });
    await settled();
    for (const title of ["活動の推移", "いつもと違う動き", "2 時期の変化", "可動部"]) expect(await panel(title).count()).toBe(1);
  });

  it("活動の推移: 活動ごとに直近と平常（前 8 こまの平均）、行を押すとその記録を選ぶ", async () => {
    const p = panel("活動の推移");
    await p.locator(".trendRow").first().waitFor();
    const names = await p.locator(".trendRow td:first-child").allInnerTexts();
    expect(names.map((x) => x.trim()).sort()).toEqual(["停泊", "航行"]);
    // 30 日の幅は週ごと（MIKAGE と同じ自動のますの幅）
    expect(await p.locator(".trendHead").innerText()).toContain("週");
    await p.locator(".trendRow", { hasText: "航行" }).click();
    await settled();
    expect((await selections()).map((s) => s.label)).toEqual([expect.stringMatching(/^航行（直近の週）$/)]);
    await clear();
    // 分け方を格子に、地図で
    await p.locator("select[aria-label=分け方]").selectOption("grid");
    await p.getByRole("radio", { name: "地図" }).click();
    await p.locator("canvas").first().waitFor();
    expect(await p.innerText()).toContain("平常");
    await p.getByRole("radio", { name: "一覧" }).click();
  });

  it("いつもと違う動き: いつもの場所から外れた・いつもより長く確認なし", async () => {
    const p = panel("いつもと違う動き");
    await p.locator(".unusualItem").first().waitFor();
    const items = await p.locator(".unusualItem").evaluateAll((xs) => xs.map((x) => ({
      name: x.querySelector("b")!.textContent, kinds: [...x.querySelectorAll(".unusualHit")].map((h) => (h as HTMLElement).dataset.kind),
    })));
    expect(items).toContainEqual({ name: "さまよい丸", kinds: ["場所"] });
    expect(items).toContainEqual({ name: "るすばん丸", kinds: ["確認なし"] });
    expect(await p.locator(".unusualItem", { hasText: "さまよい丸" }).innerText()).toMatch(/いつもの場所から 2\d km/);
    await p.locator(".unusualItem", { hasText: "るすばん丸" }).click();
    await settled();
    expect((await selections()).map((s) => s.label)).toEqual(["るすばん丸"]);
    // もう一度押すと外す（記録がいくつあっても）
    await p.locator(".unusualItem", { hasText: "るすばん丸" }).click();
    await settled();
    expect(await selections()).toEqual([]);
  });

  it("2 時期の変化: 直近 7 日と直前 7 日。増えた・動いた・確認なし、数を押すとそれだけ", async () => {
    const p = panel("2 時期の変化");
    await p.locator(".changeItem").first().waitFor();
    const kindOf = async (name: string) => p.locator(".changeItem", { hasText: name }).first().getAttribute("data-kind");
    expect(await kindOf("あたらし丸")).toBe("増えた");
    expect(await kindOf("さまよい丸")).toBe("動いた");
    expect(await kindOf("るすばん丸")).toBe("確認なし");
    await p.locator(".changeCounts button[data-kind=動いた]").click();
    expect(await p.locator(".changeItem").allInnerTexts()).toEqual([expect.stringContaining("さまよい丸")]);
    await p.locator(".changeItem").first().click();
    await settled();
    expect((await selections()).map((s) => s.label)).toEqual(["さまよい丸（動いた）"]);
    await clear();
    await p.locator(".changeCounts button[data-kind=動いた]").click();
    // 1 年前と比べる: 前と後の年も書く
    const spans = p.locator(".changeSpans");
    // （年は、2 つの期間が年をまたぐときも付く: 1 月の前半）
    expect(await spans.innerText()).toMatch(/^前 (\d{4}\/)?\d+\/\d+〜/);
    await p.locator("select[aria-label=前の期間]").selectOption("year");
    expect(await spans.innerText()).toMatch(/^前 (\d{4})\/\d+\/\d+〜\d{4}\/\d+\/\d+ → 後 \d{4}\//);
    await p.locator("select[aria-label=前の期間]").selectOption("prev");
    // 開いたままで日付が変わる: 「更新」で、後の期間の終わりも次の日に
    const before = await spans.innerText();
    await page.evaluate(() => { const w = window as unknown as { realNow?: () => number }; const real = Date.now.bind(Date); w.realNow = real; Date.now = () => real() + 86400_000; });
    await page.click("button:text-is('更新')");
    await expect.poll(() => spans.innerText()).not.toBe(before);
    await page.evaluate(() => { Date.now = (window as unknown as { realNow: () => number }).realNow; });
    await page.click("button:text-is('更新')");
    await expect.poll(() => spans.innerText()).toBe(before);
    await settled();
  });

  it("可動部: いまの一覧（変わったところに ●）・状態の推移・変わった記録", async () => {
    const p = panel("可動部");
    await p.locator(".partsNow tbody tr").first().waitFor({ timeout: 30_000 });
    expect(await p.locator("select[aria-label=分類] option:checked").innerText()).toContain("船舶 > 貨物船");
    const rows = await p.locator(".partsNow tbody tr").allInnerTexts();
    expect(rows.find((x) => x.includes("あさひ丸"))).toMatch(/閉/);
    expect(rows.find((x) => x.includes("第三海洋丸"))).toMatch(/開/);
    // 移動部品: レール上の位置（全長があれば m も）
    expect(rows.find((x) => x.includes("あさひ丸"))).toContain("65%（130 m）");
    expect(await p.locator(".partsNow tbody tr", { hasText: "あさひ丸" }).locator(".partChanged").count()).toBeGreaterThanOrEqual(1);
    // 第三海洋丸は自分の平面図: 2 つのクレーンはない部品（—）、サイドランプはその個体だけ（ほかは —、言っていなければ記録なし）
    const heads = (await p.locator(".partsNow thead th").allInnerTexts()).map((x) => x.trim());
    expect(heads.slice(2)).toEqual(["ハッチ", "クレーン", "門型クレーン", "サイドランプ"]);
    const cells = async (name: string) => (await p.locator(".partsNow tbody tr", { hasText: name }).locator("td").allInnerTexts()).slice(1).map((x) => x.trim());
    expect((await cells("第三海洋丸")).slice(1)).toEqual(["—", "—", "記録なし"]);
    expect((await cells("あさひ丸"))[3]).toBe("—");
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
    await p.getByRole("radio", { name: "状態の推移" }).click();
    await p.locator(".partsBars").waitFor();
    expect(await p.locator(".partsTrends").innerText()).toContain("開");
    await p.getByRole("radio", { name: "変化した記録" }).click();
    const changes = await p.locator(".partsChanges tbody tr").allInnerTexts();
    expect(changes.some((x) => x.includes("閉→開"))).toBe(true);
    expect(changes.some((x) => x.includes("位置 格納位置（0%）→65%（130 m）") && x.includes("あさひ丸"))).toBe(true);
    expect(changes.some((x) => x.includes("開→閉") && x.includes("あさひ丸"))).toBe(true);
    await p.locator(".partsChanges tbody tr").first().click();
    await settled();
    expect((await selections()).length).toBe(1);
    await clear();
  });

  it("可動部の平面図: すべての対象物 → 押した記録の時点・前の記録との比較・前後の記録", async () => {
    const p = panel("可動部");
    await p.getByRole("radio", { name: "平面図" }).click();
    await p.locator(".planGrid .planSmall").first().waitFor();
    const names = await p.locator(".planGrid .planSmall").allInnerTexts();
    expect(names.some((x) => x.includes("あさひ丸") && /変化 [1-3]/.test(x))).toBe(true);
    // 押すと、その記録（最後: ハッチ 開→閉、クレーン 前→右 90°、門型クレーン 0→65%）を大きく。ほかのパネルにもその記録
    await p.locator(".planSmall", { hasText: "あさひ丸" }).click();
    await settled();
    const last = cargoSeen().filter((x) => x.k === 1).at(-1)!;
    expect((await selections()).map((s) => s.label)).toEqual([expect.stringMatching(/^あさひ丸 \d{4}-\d\d-\d\d 10:00/)]);
    const fig = p.locator(".planBig .planFigure");
    await fig.waitFor();
    expect(await fig.getAttribute("aria-label")).toMatch(/^あさひ丸 .* の平面図: ハッチ 閉・クレーン 右 90°・門型クレーン 65%（130 m）$/);
    expect(await fig.locator("[data-part=hatch][data-state=閉]").count()).toBe(1);
    expect(await fig.locator("[data-part=crane]").first().getAttribute("data-angle")).toBe("90");
    // 移動部品: レールの 65% に部品、前の位置（定位置）に破線の枠
    expect(await fig.locator("[data-part=gantry]").first().getAttribute("data-pos")).toBe("65");
    expect(await fig.locator(".planRail").count()).toBe(1);
    expect(await fig.locator(".planWas").count()).toBe(1);
    expect(await fig.locator(".planRail").innerHTML()).toContain("格納位置");
    expect(await fig.locator(".planChanged").count()).toBe(3);
    // 低いパネルでも、大きい図と前後の記録は重ならない
    const [big, film] = [(await p.locator(".planBig").boundingBox())!, (await p.locator(".planFilm").boundingBox())!];
    expect(big.y + big.height).toBeLessThanOrEqual(film.y);
    expect(await p.locator(".planNews").innerText()).toMatch(/^前の記録（\d+\/\d+）から変わった 3$/);
    expect(await p.locator(".planTable tr[data-part=hatch]").innerText()).toMatch(/閉\s*!\s*開/);
    // 前の記録へ: 図も選択も移る
    await p.getByRole("button", { name: "前の記録" }).click();
    await settled();
    expect(await fig.locator("[data-part=hatch][data-state=開]").count()).toBe(1);
    expect(await selections()).toHaveLength(1);
    expect(await p.locator(".planFilm [aria-current=true]").getAttribute("data-record")).not.toBe(last.id);
    expect(await p.getByRole("button", { name: "次の記録" }).isEnabled()).toBe(true);
    await clear();
    // ほかのパネルで記録を押すと、その記録の時点に。前後の記録は絞られていても並ぶ
    const c = panel("いつもと違う動き");
    await c.locator(".unusualItem", { hasText: "さまよい丸" }).click();
    await settled();
    expect(await p.locator("select[aria-label=対象物] option:checked").innerText()).toBe("さまよい丸");
    expect(await p.locator(".planFilm .planSmall").count()).toBeGreaterThan(5);
    expect(await fig.locator("[data-state]").count()).toBe(0);
    await clear();
    await p.locator("select[aria-label=対象物]").selectOption("");
    expect(await p.locator(".planGrid .planSmall").count()).toBe(names.length);
    // 自分の平面図のある個体はそれで描く
    expect(await p.locator(".planOwn").count()).toBe(0);
    await p.locator("select[aria-label=対象物]").selectOption({ label: "第三海洋丸" });
    expect(await p.locator(".planOwn").innerText()).toBe("第三海洋丸の平面図");
    expect(await p.locator(".planTable tr[data-part]").evaluateAll((l) => l.map((x) => x.getAttribute("data-part")))).toEqual(["hatch", "side"]);
    expect([await fig.locator("[data-part=side]").count(), await fig.locator("[data-part=crane]").count()]).toEqual([1, 0]);
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-plan.png") });
    await p.locator("select[aria-label=対象物]").selectOption("");
  });

  it("読むだけ・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
