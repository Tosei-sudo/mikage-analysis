// MIKAGE の重ねるレイヤー（2026-12-20）: 「パネルを追加 ▸ MIKAGE ▸ MIKAGE の重ねるレイヤー」で MIKAGE の表（イベントの範囲・撮像依頼…）と
// ArcGIS Web マップのレイヤーを 1 つの地図に。Web マップ（模擬サーバーのポータルの「港の施設と区域（サンプル）」）はページが直接読み
// （MIKAGE は道とトークンだけ）、Web マップだけが名前を出すレイヤー（Harbor）も MIKAGE が通す。どれも読むだけ。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}`;
const WEB_MAP_ID = "6d1c0f3e2b8a4c7e9f0a1b2c3d4e5f60";
const ITEM = `${MOCK}/arcgis/sharing/rest/content/items/${WEB_MAP_ID}`;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** ページが送った要求（直接か MIKAGE 経由か）。 */
const direct: string[] = [];
const viaMikage: string[] = [];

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
type Res = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Res;
  return Object.keys(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as Res);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    if (r.url().startsWith(MOCK)) direct.push(r.url());
    if (r.url().endsWith("mikage/esri")) viaMikage.push(r.postData() ?? "");
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.create([], []));
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("MIKAGE の重ねるレイヤー", () => {
  it("窓: MIKAGE の表（設定ファイルにあるもの）と、Web マップを読んでそのレイヤー", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addOverlays");
    const presets = page.locator("#overlayPresets");
    await presets.waitFor();
    expect(await presets.innerText()).toContain("画像の評価");
    // はじめから選ぶのは画像の評価・不可範囲・建物・イベントの範囲
    for (const id of ["review", "unseen", "building", "event"]) expect(await page.getAttribute(`#overlay-${id}`, "data-state"), id).toBe("checked");
    for (const id of ["geofence", "reference"]) expect(await page.getAttribute(`#overlay-${id}`, "data-state"), id).toBe("unchecked");
    await page.click("#overlay-request");
    // 入力の間違い: 理由
    await page.fill("#overlayWebMap", "https://example.jp/no-map");
    await page.click("#overlayWebMapRead");
    expect(await page.locator("#overlayWebNote").innerText()).toContain("読み込みに失敗");
    // アイテムのページの URL（模擬サーバーのポータル）
    await page.fill("#overlayWebMap", `${MOCK}/arcgis/home/item.html?id=${WEB_MAP_ID}`);
    await page.click("#overlayWebMapRead");
    const layers = page.locator("#overlayWebLayers");
    await layers.waitFor();
    expect(await layers.innerText()).toContain("Web マップ「港の施設と区域（サンプル）」");
    // 上から地図の上の順。タイルのレイヤーは選べない、Web マップで非表示のものははじめは選ばない
    const rows = await layers.locator("label").allInnerTexts();
    expect(rows.map((x) => x.split("\n")[0])).toEqual(["陰影起伏", "地名", "区域 / 港の区域", "港湾施設"]);
    expect(rows[0]).toContain("重ね合わせ不可の種類");
    expect(rows[2]).toContain("条件 ACTIVE = 1");
    expect(await page.getAttribute("#overlay-wm-0", "data-disabled")).not.toBeNull();
    expect(await page.getAttribute("#overlay-wm-1", "data-state")).toBe("unchecked");
    expect(await page.getAttribute("#overlay-wm-2", "data-state")).toBe("checked");
    expect(await page.getAttribute("#overlay-wm-3", "data-state")).toBe("checked");
  });

  it("追加: 1 つの地図に MIKAGE の表と Web マップのレイヤー（Web マップと同じ色・条件）", async () => {
    await page.click("#overlayAdd");
    await page.locator("#overlayPresets").waitFor({ state: "detached" });
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = false; });
    await settled();
    const p = page.locator('section[data-panel][aria-label="MIKAGE の重ねるレイヤー"]');
    await p.waitFor();
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.peek() as {
      webMaps?: { url: string; title: string }[]; panels: { id: string; text: string; layers?: { id: string; title: string; text: string; map: { color: string; icons?: Record<string, { color: string }> }[] }[] }[] });
    expect(l.webMaps).toEqual([{ url: ITEM, title: "港の施設と区域（サンプル）" }]);
    const map = l.panels.find((x) => x.layers?.length)!;
    expect(map.layers!.map((x) => x.title)).toEqual(["不可範囲", "建物", "イベントの範囲", "撮像依頼", "港の区域", "港湾施設"]);
    const harbor = map.layers!.find((x) => x.title === "港湾施設")!;
    expect(harbor.text).toBe('SELECT * FROM "WM_港湾施設"');
    expect(harbor.map[0].color).toBe("KIND");
    expect(harbor.map[0].icons?.["灯台"]).toEqual({ color: "#ea580c" });
    // 読んだ行: イベント 1・撮像依頼 3・Web マップの港湾施設 4・港の区域は ACTIVE = 1 の 2
    const r = await results();
    const rowsOf = (title: string) => r[`${map.id}~${map.layers!.find((x) => x.title === title)!.id}`];
    for (const [title, n] of [["イベントの範囲", 1], ["撮像依頼", 3], ["港湾施設", 4], ["港の区域", 2]] as const) {
      const x = rowsOf(title);
      expect(x?.state, `${title} ${x?.error ?? ""}`).toBe("done");
      expect(x.answer!.rows.length, title).toBe(n);
    }
    // 凡例に Web マップのレイヤー
    expect(await p.innerText()).toContain("港湾施設");
  });

  it("パネルの編集のレイヤーの欄: 「MIKAGE の重ねるレイヤーから足す」で 1 つずつ", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const l = d.layout.peek() as { panels: { id: string; layers?: unknown[] }[] };
      d.editing.value = true;
      d.editorPanel.value = l.panels.find((x) => x.layers?.length);
    });
    await page.selectOption('select[aria-label="MIKAGE の重ねるレイヤーから追加"]', "geofence");
    await expect.poll(() => page.locator("[role=dialog] input").evaluateAll((l) => l.map((x) => (x as HTMLInputElement).value))).toContain("ジオフェンス");
    await page.click("#panelApply");
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.editing.value = false; });
    await settled();
    const titles = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.peek() as { panels: { layers?: { title: string }[] }[] })
      .panels.flatMap((x) => (x.layers ?? []).map((y) => y.title)));
    expect(titles.at(-1)).toBe("ジオフェンス");
    const r = await results();
    const fence = Object.entries(r).find(([k]) => k.endsWith("~geofence"));
    expect(fence?.[1].state).toBe("done");
    expect(fence?.[1].answer?.rows.length).toBeGreaterThan(0);
  });

  it("Web マップとそのレイヤーはページが ArcGIS から直接読む（MIKAGE は道とトークンだけ）。書き込みなし", async () => {
    expect(direct.some((u) => u.startsWith(`${ITEM}/data`))).toBe(true);
    expect(direct.some((u) => u.includes("/Harbor/FeatureServer/0/query"))).toBe(true);
    expect(direct.some((u) => u.includes("/Harbor/FeatureServer/1/query"))).toBe(true);
    expect(viaMikage.filter((b) => b.includes("sharing") || b.includes("Harbor"))).toEqual([]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("保存して開き直すと、Web マップを読み直して同じ地図に", async () => {
    const saved = await page.evaluate(async () => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setItemProps({ title: "重ねるレイヤーの確認" });
      await d.saveNow();
      return (d.item.peek() as { id: string }).id;
    });
    expect(saved).toBeTruthy();
    await page.reload();
    await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
    await toView(page, "#viewDashboard");
    await page.evaluate((id) => (window as unknown as Win).__analysis.dash.open(id), saved);
    await settled();
    const r = await results();
    const harbor = Object.entries(r).filter(([, x]) => x.answer?.columns.includes("KIND"));
    expect(harbor.length).toBe(1);
    expect(harbor[0][1].answer!.rows.length).toBe(4);
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.dash.problems.peek())).toEqual([]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);

    const again = async (before: () => Promise<unknown>) => {
      await page.reload();
      await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
      await before();
      await toView(page, "#viewDashboard");
      await page.evaluate((id) => (window as unknown as Win).__analysis.dash.open(id), saved);
    };
    const problems = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.problems.peek() as string[]);
    const rows = async () => Object.values(await results()).find((x) => x.answer?.columns.includes("KIND"))?.answer?.rows.length ?? 0;
    // 開いたときに読めなかった Web マップの知らせは、「更新」で読めたら消える
    await again(() => page.route(`${ITEM}/data*`, (r) => r.fulfill({ json: { error: { code: 503, message: "停止中" } }, headers: { "Access-Control-Allow-Origin": "*" } })));
    await expect.poll(problems, { timeout: 30_000 }).toEqual([expect.stringMatching(/^Web マップ「港の施設と区域（サンプル）」の読み込みに失敗: /)]);
    await page.unroute(`${ITEM}/data*`);
    await page.getByRole("button", { name: "更新", exact: true }).click();
    await expect.poll(rows, { timeout: 30_000 }).toBe(4);
    expect(await problems()).toEqual([]);
    // Web マップを読んでいる間に編集しても、データを読む
    let pass = () => {};
    const held = new Promise<void>((ok) => { pass = ok; });
    await again(() => page.route(`${ITEM}/data*`, async (r) => { await held; await r.continue(); }));
    await page.waitForFunction(() => (window as unknown as Win).__analysis.dash.item.peek());
    await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.putPanel({ ...(d.blankPanel("text") as unknown as object), id: "memo", title: "待つ間のメモ", body: "x" }); });
    pass();
    await expect.poll(rows, { timeout: 30_000 }).toBe(4);
    await page.unroute(`${ITEM}/data*`);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});

describe("画像・判読の鮮度（テンプレート）", () => {
  it("地名ごとに最後の画像・最後の判読からの日数で塗る。一覧は古い順、数はしばらく見ていない地名", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    await page.click("#dashTemplates");
    await page.click(".dashTemplate[data-template=freshness]");
    await page.waitForSelector("section[data-panel=t6]");
    await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).filter((x) => x.state === "done").length === 3, null, { timeout: 60_000 });
    await settled();
    const r = await results();
    expect(Object.entries(r).filter(([, x]) => x.error)).toEqual([]);
    // 地名（有効なもの）すべてに鮮度。地図の色の列と一覧の行の数が合う
    // 期間ははじめ 90 日（画像・判読済みの日時で絞る。地名は絞らない）
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.dash.period.value)).toBe("90d");
    expect(await page.getAttribute(".dashPeriod button:has-text('90 日')", "aria-pressed")).toBe("true");
    const areas = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { rows: number }>)["地名"].rows);
    expect(areas).toBeGreaterThan(0);
    for (const id of ["t4", "t5"]) {
      const a = r[id].answer!;
      expect(a.rows.length, id).toBe(areas);
      const by = a.columns.indexOf(id === "t4" ? "画像の鮮度" : "判読の鮮度");
      for (const row of a.rows) expect(["7 日以内", "30 日以内", "90 日以内", "90 日より前", "期間の中になし"], id).toContain(row[by]);
    }
    const list = r.t6.answer!;
    expect(list.rows.length).toBe(areas);
    const days = list.rows.map((x) => x[list.columns.indexOf("判読からの日数")] as number | null).map((x) => x ?? 99999);
    expect(days).toEqual([...days].sort((x, y) => y - x));
    // 数 = 判読が 30 日以上ない（または期間の中にない）地名
    expect(Number(r.t3.answer!.rows[0][0])).toBe(days.filter((x) => x >= 30).length);
    const img = list.rows.map((x) => x[list.columns.indexOf("画像からの日数")] as number | null).map((x) => x ?? 99999);
    expect(Number(r.t2.answer!.rows[0][0])).toBe(img.filter((x) => x >= 30).length);
    // 模擬サーバーの画像は最近のもの → 画像の新しい地名がある
    expect(img.some((x) => x < 30)).toBe(true);
    expect(await page.locator("section[data-panel=t4] .ol-viewport").count()).toBe(1);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
