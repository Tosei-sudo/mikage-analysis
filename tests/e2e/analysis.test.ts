// 空間・時空間の分析: 地図の横の「分析」で 6 つ（7 種類）の分析を流し、答えの表・グラフ・地図の層・分析ノート・取消を確かめる。
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const PAGE = inject("page");
let browser: Browser;
let page: Page;
const errors: string[] = [];
const outside: string[] = [];

type Any = Record<string, any>;
type Win = { __analysis: { sql: Any; map: Any; mapCtl: Any; an: Any; notes: Any } };
const idle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
const anIdle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.an.running.value, null, { timeout: 60_000 });

async function run(sql: string): Promise<{ error: string; rows: number }> {
  await toView(page, "#viewSql");
  // 地図を出しているときは、入力欄を開いてから書く
  if (await page.isVisible(".foldedInput")) await page.click(".foldedInput");
  await page.fill(".editor textarea", sql);
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await idle();
  return page.evaluate(() => { const s = (window as unknown as Win).__analysis.sql; return { error: s.error.value, rows: s.result.value?.rows.length ?? -1 }; });
}

/** 条件を決めて「実行」を押し、答え（エラーなら言葉）を返す。 */
async function analyse(patch: Any): Promise<{ error: string; result: Any | null }> {
  await page.evaluate((p) => (window as unknown as Win).__analysis.an.setParams(p), patch);
  await page.click(".anForm button.primary");
  await page.waitForTimeout(100);
  await anIdle();
  return page.evaluate(() => {
    const a = (window as unknown as Win).__analysis.an;
    return { error: a.error.value as string, result: a.result.value ? JSON.parse(JSON.stringify({ note: a.result.value.note, value: a.result.value.value, params: a.result.value.params })) : null };
  });
}

// 20 か所に 15 行ずつ（5 組の「船・車・機」。船と車は 2 m、機は 55 m 離れ、組どうしは 100 m）。
// 場所ごとに 2 日ずつずれた日。画像は場所と組ごと（船・車・機が 1 枚に）
const SITES = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 299)
SELECT 'R' || i AS ID, CASE (i / 20) % 3 WHEN 0 THEN '船' WHEN 1 THEN '車' ELSE '機' END AS KIND,
  139.5 + ((i % 20) % 5) * 0.05 + (i / 60) * 0.001 + CASE (i / 20) % 3 WHEN 1 THEN 0.00002 ELSE 0 END AS LON,
  35.0 + ((i % 20) / 5) * 0.05 + CASE (i / 20) % 3 WHEN 2 THEN 0.0005 ELSE 0 END AS LAT,
  strftime('%Y-%m-%d %H:%M:%S', '2026-11-01 00:00:00', '+' || ((i % 20) * 2 + (i / 20) % 2) || ' days', '+' || (i % 7) || ' hours') AS AT,
  'IMG-' || (i % 20) || '-' || (i / 60) AS IMAGE_ID, i AS N FROM n`;

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { if (!/^(data|blob):|^http:\/\/(127\.0\.0\.1|localhost):/.test(r.url())) outside.push(r.url()); });
  await page.goto(PAGE);
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
});
afterAll(async () => { await browser?.close(); });

describe("空間・時空間の分析", () => {
  it("レイヤーがないときは出し方を言い、結果を出すと分析するレイヤーに入る", async () => {
    await toView(page, "#viewSql");
    await page.click(".sideTabs button:has-text('分析')");
    await page.waitForSelector("#mapView:not(.hidden)");
    expect(await page.textContent(".anPanel")).toContain("先に位置の列のある結果を表示");
    expect(await run(SITES)).toMatchObject({ error: "", rows: 300 });
    await page.waitForSelector(".anForm");
    expect(await page.inputValue(".anForm label:has-text('レイヤー') select")).toBe("現在の結果");
    expect(await page.$eval(".sqlLayout", (e) => e.classList.contains("wide"))).toBe(true);
  });

  it("クロス K 関数: 船のまわりに車が多い（近い距離で包絡線より上）", async () => {
    await page.selectOption(".anForm label:has-text('分析') select", "k");
    await page.selectOption(".anForm label:has-text('種類の列') select", "KIND");
    // A・B の選択肢は値の数つき（船（100））
    expect(await page.$$eval(".anForm select option", (o) => o.map((x) => x.textContent))).toContain("船（100）");
    const { error, result } = await analyse({ a: "船", b: "v:車", nsim: 39, rmax: 3000 });
    expect(error).toBe("");
    expect(result!.value.k.nA).toBe(100);
    expect(result!.value.k.nB).toBe(100);
    expect(result!.value.k.r).toHaveLength(40);
    expect(result!.value.k.above.length).toBeGreaterThan(0);
    expect(await page.textContent(".anResult")).toContain("偶然より多数");
    expect(await page.$$(".anResult svg path.envelope")).toHaveLength(1);
    // 1 種類: B を「なし」
    const uni = await analyse({ b: "" });
    expect(uni.result!.value.k.nB).toBe(0);
    expect(await page.textContent(".anResult")).toContain("一様に配置した点");
  });

  it("ノックス検定: 近さの表と期待との比", async () => {
    const { error, result } = await analyse({ kind: "knox", dsList: "200, 2000", dtList: "1, 3", nsim: 39 });
    expect(error).toBe("");
    const cells = result!.value.knox.cells as Any[];
    expect(cells).toHaveLength(4);
    const near = cells.find((c) => c.ds === 200 && c.dt === 86400000)!;
    expect(near.observed).toBeGreaterThan(near.expected);
    expect(near.p).toBeCloseTo(1 / 40, 9);
    expect(await page.$$(".anTable.knox td")).toHaveLength(4);
  });

  it("マンテル検定: 相関と p 値、点の上限で抜き出す", async () => {
    const { error, result } = await analyse({ kind: "mantel", nsim: 19, maxN: 120 });
    expect(error).toBe("");
    expect(result!.value.mantel.n).toBe(120);
    expect(result!.value.mantel.total).toBe(300);
    expect(Math.abs(result!.value.mantel.r)).toBeLessThanOrEqual(1);
    expect(result!.note).toContain("300 点から 120 点を抽出して");
  });

  it("時空間ホットスポット: 箱の層を足し、時間の帯を最後の区切りにする", async () => {
    const { error, result } = await analyse({ kind: "hotspot", cellKm: 2, shape: "hex", step: 1, stepUnit: "day", nearKm: 0, back: 1 });
    expect(error).toBe("");
    const cube = result!.value.cube;
    expect(cube.T).toBeGreaterThan(30);
    const layers = await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.map((l: Any) => ({ name: l.spec.name, analysis: Boolean(l.analysis), mode: l.spec.colorMode, time: l.spec.time })));
    expect(layers.find((l: Any) => l.name === "時空間ホットスポット")).toMatchObject({ analysis: true, mode: "hotspot", time: "時間" });
    const win = await page.evaluate(() => (window as unknown as Win).__analysis.map.timeWindow.value as [number, number]);
    expect(win[1] - win[0]).toBe(86400000 - 1);
    expect(await page.textContent(".anResult")).toContain("ホットスポット（99%）");
  });

  it("エマージングホットスポット: 場所ごとの種類、格子を押すと時系列", async () => {
    const { error, result } = await analyse({ kind: "emerging" });
    expect(error).toBe("");
    // ホットスポットで決めた時間の帯は外す
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.map.timeWindow.value)).toBe(null);
    const e = result!.value.emerging;
    expect(e.pattern).toHaveLength(result!.value.cube.L);
    const layer = await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.find((l: Any) => l.spec.name === "エマージングホットスポット"));
    expect(layer.spec.colorMode).toBe("emerging");
    expect(layer.data.columns).toContain("種類");
    // 格子を押した（地図の層の onPick）
    await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.find((l: Any) => l.spec.name === "エマージングホットスポット").onPick(0));
    await page.waitForSelector(".anResult h4");
    expect(await page.textContent(".anResult h4")).toMatch(/^格子 1:/);
    // 前の答えの層（ホットスポット）は隠す
    const hot = await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.find((l: Any) => l.spec.name === "時空間ホットスポット").spec.visible);
    expect(hot).toBe(false);
  });

  it("共起パターン（場所）: 同じ場所の船と車と機。行を押すと例を地図に", async () => {
    await page.selectOption(".anForm label:has-text('分析') select", "coloc");
    await page.selectOption(".anForm label:has-text('種類の列') select", "KIND");
    const { error, result } = await analyse({ dist: 200, dtDays: 0, minPI: 0.5, maxSize: 3, nsim: 19 });
    expect(error).toBe("");
    const pats = result!.value.co.patterns as Any[];
    const three = pats.find((p) => p.types.length === 3)!;
    expect(three.pi).toBe(1);
    expect(pats.filter((p) => p.types.length === 2)).toHaveLength(3);
    await page.click(".anTable tr.click >> nth=0");
    const ex = await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.find((l: Any) => l.spec.name === "共起の例"));
    expect(ex.data.rows.length).toBeGreaterThan(0);
    expect(String(ex.data.rows[0][3])).toMatch(/^MULTILINESTRING/);
    // 時間差 1 時間以内にすると組の例が減る
    const timed = await analyse({ dtDays: 1 / 24 });
    expect(timed.result!.value.co.patterns.length).toBeLessThanOrEqual(pats.length);
  });

  it("共起パターン（まとまり）: 画像ごとの組と規則、日でまとめることもできる", async () => {
    await page.selectOption(".anForm label:has-text('分析') select", "items");
    await page.selectOption(".anForm label:has-text('まとまりの列') select", "IMAGE_ID");
    await page.selectOption(".anForm label:has-text('種類の列') select", "KIND");
    const { error, result } = await analyse({ minSupport: 0.1, minConfidence: 0.5, maxSize: 3 });
    expect(error).toBe("");
    expect(result!.value.items.baskets).toBe(100);
    expect(result!.value.items.sets.some((s: Any) => s.items.length === 3)).toBe(true);
    expect(result!.value.items.rules.length).toBeGreaterThan(0);
    const byDay = await analyse({ groupCol: "day:AT" });
    expect(byDay.error).toBe("");
    expect(byDay.result!.value.items.baskets).toBeGreaterThan(10);
    await page.click(".anResult .seg button:has-text('リフトの図')");
  });

  it("取消で止まり、エラーにならない", async () => {
    await page.evaluate(() => {
      const a = (window as unknown as Win).__analysis.an;
      a.setParams({ kind: "mantel", nsim: 999, maxN: 3000 });
      void a.run();
      setTimeout(() => a.cancel(), 30);
    });
    await anIdle();
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.an.error.value)).toBe("");
    // 取り消したあとも次が流れる
    expect((await analyse({ kind: "mantel", nsim: 9, maxN: 100 })).error).toBe("");
  });

  it("分析ノートに条件を残し、開いて流し直すと同じ分析をする", async () => {
    await analyse({ kind: "knox", dsList: "500", dtList: "2", nsim: 19 });
    await page.click(".anResult button:has-text('ノートに追加')");
    await page.waitForSelector("dialog.modal");
    await page.fill("dialog.modal input", "近さの検定");
    await page.click("dialog.modal button.primary");
    const entry = await page.evaluate(() => (window as unknown as Win).__analysis.notes.note.value.entries.at(-1));
    expect(entry.analysis).toMatchObject({ kind: "knox", layer: "現在の結果", dsList: "500", dtList: "2" });
    // 違う分析にしてから、ノートの項目を流す
    await analyse({ kind: "mantel", nsim: 9, maxN: 100 });
    await page.evaluate(() => { (window as unknown as Win).__analysis.an.result.value = null; });
    const i = await page.evaluate(() => (window as unknown as Win).__analysis.notes.note.value.entries.length - 1);
    await page.evaluate((k) => (window as unknown as Win).__analysis.notes.runEntry(k), i);
    await anIdle();
    const again = await page.evaluate(() => (window as unknown as Win).__analysis.an.result.value?.params);
    expect(again).toMatchObject({ kind: "knox", dsList: "500" });
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.sql.sideTab.value)).toBe("analysis");
    await page.click(".sideTabs button:has-text('データ')");
    expect(await page.textContent(".sideBox[aria-label=分析ノート]")).toContain("ノックス検定");
    await page.click(".sideTabs button:has-text('分析')");
  });

  it("実行し直すと前の行での分析だと言い、「残す」と名前が変わっても同じレイヤーを指す", async () => {
    expect(await run(SITES.replace("i < 299", "i < 199"))).toMatchObject({ error: "", rows: 200 });
    expect(await page.textContent(".anResult")).toContain("結果が更新される前の行での分析");
    expect((await analyse({ kind: "knox", nsim: 9 })).error).toBe("");
    expect(await page.textContent(".anResult")).not.toContain("結果が更新される前の行での分析");
    await page.click(".sideTabs button:has-text('レイヤー')");
    await page.click(".mlayer button:has-text('残す')");
    const name = await page.evaluate(() => (window as unknown as Win).__analysis.map.layers.value.find((l: Any) => !l.analysis).spec.name as string);
    expect(name).toMatch(/^結果 \d+$/);
    await page.click(".sideTabs button:has-text('分析')");
    expect(await page.inputValue(".anForm label:has-text('レイヤー') select")).toBe(name);
    expect(await page.textContent(".anResult")).toContain(`${name}: `);
  });

  it("外の URL に行かず、エラーもない", () => {
    expect(outside).toEqual([]);
    expect(errors).toEqual([]);
  });
});
