// ダッシュボードのパネルの見え方と地図の道具（実機で見つけた不具合の戻り止め）: 円で囲んで選ぶ・縮尺の線・値がない数値・
// 項目を選んでいないグラフ・指標の単位・テンプレート「撮像率」の件数・条件の範囲（Enter）・低いカレンダー・
// もう一度押して外す・パネル 1 つの誤り・「絞り込み中」の付くパネル・対象の地名。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];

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

type Dash = Record<string, { value: unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash } };
const settled = () => page.waitForFunction(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const all = [...Object.values(d.results.value as Record<string, { state: string }>), ...Object.values(d.dataResults.value as Record<string, { state: string }>)];
  return all.length > 0 && all.every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashTemplates");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

const build = (o: Record<string, unknown> = {}) => ({ group: "", time: "", measure: "count", of: "", split: "", ...o });
const panel = (id: string, kind: string, box: [number, number, number, number], extra: Record<string, unknown>) => ({
  id, kind, title: id, x: box[0], y: box[1], w: box[2], h: box[3], lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "観測", link: kind === "map" ? "highlight" : "filter", build: null, ...extra,
});

describe("パネルの見え方と地図の道具", () => {
  it("値がない数値は「—」・項目のないグラフは理由・単位が空なら指標の単位", async () => {
    await page.evaluate(([panels, data]) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.create(panels, data, [], {});
      d.layout.value = { ...(d.layout.value as object), metrics: [{ name: "確実の割合", data: "観測", expr: `SUM("CONFIDENCE" = '確実') * 100.0 / COUNT(*)`, unit: "%", digits: null, note: "" }] };
      d.runAll();
    }, [[
      panel("空の平均", "number", [0, 0, 3, 3], { text: 'SELECT AVG("LENGTH_M") AS "平均" FROM "観測" WHERE 1 = 0', number: { value: "平均", reference: "", unit: "m" } }),
      panel("項目なし", "chart", [3, 0, 3, 3], { build: build(), text: 'SELECT COUNT(*) AS "件数" FROM "観測"', chart: { kind: "bar", x: "", ys: [], color: "" } }),
      panel("割合", "number", [6, 0, 3, 3], { build: build({ metric: "確実の割合" }), text: 'SELECT 指標("確実の割合") AS "確実の割合" FROM "観測"', number: { value: "確実の割合", reference: "", unit: "" } }),
      panel("地図", "map", [0, 3, 12, 6], { build: build(), text: 'SELECT * FROM "観測"', mapOpts: { scale: true } }),
    ], [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION WHERE DELETED_AT IS NULL", key: "OBJECTID", time: "IMAGE_TIME" }]] as const);
    await settled();
    expect(await page.locator("section[data-panel='空の平均'] .number").innerText()).toBe("—");
    expect(await page.locator("section[data-panel='項目なし'] .noGroup").innerText()).toContain("項目の列が未選択");
    expect(await page.locator("section[data-panel='割合'] .number").innerText()).toMatch(/^[\d.]+ %$/);
  });

  it("地図: 縮尺の線・円を引っ張って囲んで選ぶ", async () => {
    await page.waitForSelector("section[data-panel='地図'] .ol-scale-line .ol-scale-line-inner", { timeout: 30_000 });
    await page.click("section[data-panel='地図'] [aria-label='円で選ぶ']");
    const box = (await page.locator("section[data-panel='地図'] .panelMap").boundingBox())!;
    const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    // 全体に合わせた地図の真ん中から上下の端まで: 印がすべて入る（横に長いので左右も）
    await page.mouse.move(cx + 40, cy, { steps: 3 });
    await page.mouse.move(cx + Math.min(box.width, box.height * 1.6) / 2 - 4, cy, { steps: 5 });
    await page.mouse.up();
    const picked = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.value as { panel: string; label: string }[]).map((x) => [x.panel, x.label]));
    await expect.poll(picked, { timeout: 10_000 }).toEqual([["地図", expect.stringMatching(/^OBJECTID( \d+ 件| = )/)]]);
    await page.click("section[data-panel='地図'] [aria-label='円で選ぶ']");
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.clearSelection());
    await settled();
  });

  it("テンプレート「撮像率」: 未撮像・結果待ちは数えた件数（行の数でなく）", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    await page.click("#dashTemplates");
    await page.click(".dashTemplate[data-template=captureRate]");
    await page.waitForSelector("section[data-panel=t7]", { timeout: 60_000 });
    await settled();
    for (const id of ["t2", "t3"]) {
      const n = await page.evaluate((k) => ((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { rows: unknown[][] } }>)[k].answer?.rows[0][0], id);
      await expect.poll(() => page.locator(`section[data-panel=${id}] .number`).innerText()).toBe(`${n} 件`);
    }
  });

  it("条件の範囲: 数は Enter・日付は選んだときに絞る。「すべて解除」は 1 回で効く", async () => {
    await page.evaluate(([panels, data]) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.close(true);
      d.create(panels, data, [], {});
      d.runAll();
    }, [[
      panel("長さ", "selector", [0, 0, 4, 3], { text: 'SELECT MIN("LENGTH_M") AS "最小", MAX("LENGTH_M") AS "最大" FROM "観測"', selector: { mode: "number", column: "LENGTH_M", param: "", param2: "", style: "dropdown", multiple: false, values: [], initial: null } }),
      panel("期間", "selector", [4, 0, 4, 3], { text: `SELECT MIN(DATE("IMAGE_TIME")) AS "最小", MAX(DATE("IMAGE_TIME")) AS "最大" FROM "観測"`, selector: { mode: "date", column: "IMAGE_TIME", param: "", param2: "", style: "dropdown", multiple: false, values: [], initial: null } }),
      panel("件数", "number", [8, 0, 4, 3], { text: 'SELECT COUNT(*) AS "件数" FROM "観測"', number: { value: "件数", reference: "", unit: "件" } }),
    ], [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION WHERE DELETED_AT IS NULL", key: "OBJECTID", time: "IMAGE_TIME" }]] as const);
    await settled();
    const labels = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.value as { panel: string }[]).map((x) => x.panel));
    const from = (id: string) => page.locator(`section[data-panel='${id}'] input[aria-label='から']`);
    await from("長さ").fill("100");
    expect(await labels()).toEqual([]);
    await from("長さ").press("Enter");
    await expect.poll(labels).toEqual(["長さ"]);
    // 欄を離れなくても絞る（離れたときに絞ると、上の帯が増えて押したいボタンがずれる）
    await from("期間").fill("2026-01-01");
    await expect.poll(labels).toEqual(["長さ", "期間"]);
    // 日付を途中まで消して離れても、数でない文字でも、範囲は前のまま（ブラウザはどちらも空として渡す）
    const filters = () => page.evaluate(() => JSON.stringify((window as unknown as Win).__analysis.dash.selections.value));
    const before = await filters();
    for (const [id, keys, text] of [["期間", ["Backspace"], "「から」が入力途中"], ["長さ", ["End", "-"], "「から」が数でない"]] as const) {
      await from(id).focus();
      for (const k of keys) await page.keyboard.press(k);
      await from(id).blur();
      await page.locator(`section[data-panel='${id}']`).getByText(text).waitFor();
      expect(await filters()).toBe(before);
    }
    // 直せば知らせは消えて絞る。ほかで外せば、打ちかけも消える
    await from("期間").fill("2026-02-01");
    await expect.poll(filters).toContain("2026-02-01");
    await expect.poll(() => page.locator("section[data-panel='期間']").getByText("「から」が入力途中").count()).toBe(0);
    await from("期間").focus();
    await page.keyboard.press("Backspace");
    await page.getByRole("button", { name: "すべて解除" }).click();
    await expect.poll(() => from("期間").evaluate((x: HTMLInputElement) => x.validity.badInput)).toBe(false);
    await expect.poll(labels).toEqual([]);
    await expect.poll(async () => [await from("長さ").inputValue(), await from("期間").inputValue()]).toEqual(["", ""]);
  });

  it("低いカレンダー: 「他 n 件」が日付のます目からはみ出さない", async () => {
    await page.evaluate(([panels, data]) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.close(true);
      d.create(panels, data, [], {});
      d.layout.value = { ...(d.layout.value as object), height: "scroll" };
      d.runAll();
    }, [[panel("予定表", "calendar", [0, 0, 12, 5], { data: "予定", text: 'SELECT * FROM "予定"' })],
      [{ name: "予定", lang: "sql", text: `WITH k(n) AS (VALUES (1),(2),(3),(4),(5),(6)) SELECT DATE('now', '+9 hours') || 'T0' || n || ':00:00' AS "日時", '予定' || n AS "名前" FROM k`, key: "", time: "日時" }]] as const);
    await settled();
    const more = page.locator("section[data-panel='予定表'] .calBox").getByText(/^他 ?\d+ ?件$/).first();
    await more.waitFor({ timeout: 30_000 });
    const over = await more.evaluate((el) => el.getBoundingClientRect().bottom - el.closest("[role=cell]")!.getBoundingClientRect().bottom);
    expect(over).toBeLessThanOrEqual(1);
  });

  it("何行かをまとめた棒をもう一度押すと外れる・1 つのパネルの描画の誤りはそのパネルだけ", async () => {
    await page.evaluate(([panels, data]) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.close(true);
      d.create(panels, data, [], {});
      d.runAll();
    }, [[
      panel("種類", "chart", [0, 0, 6, 5], { text: 'SELECT "OBJECTID","KIND" FROM "観測"', chart: { kind: "bar", x: "KIND", ys: [], color: "" } }),
      panel("件数", "number", [6, 0, 3, 3], { text: 'SELECT COUNT(*) AS "件数" FROM "観測"', number: { value: "件数", reference: "", unit: "件" } }),
    ], [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION WHERE DELETED_AT IS NULL", key: "OBJECTID", time: "IMAGE_TIME" }]] as const);
    await settled();
    /** 0〜2 行目をまとめて選ぶ（棒を押したとき・範囲で囲んだとき）。選んでいる組の数を返す。 */
    const pick = (add: boolean, range: boolean) => page.evaluate(([a, r]) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.selectRows(d.panelById("種類"), [0, 1, 2], a, r);
      return (d.selections.value as { tuples: unknown[] }[]).map((x) => x.tuples.length);
    }, [add, range] as const);
    const [n] = await pick(false, false);
    expect(n).toBeGreaterThan(1);
    expect(await pick(false, false)).toEqual([]);
    expect([await pick(false, true), await pick(false, true), await pick(true, true), await pick(true, false)]).toEqual([[n], [n], [n], []]);

    // 壊れた設定（ys がない）を渡して、グラフの描画だけを落とす
    const before = errors.length;
    const chart = (ys: string[] | null) => page.evaluate((y) => {
      const d = (window as unknown as Win).__analysis.dash;
      const l = d.layout.value as { panels: { id: string; chart: object }[] };
      d.layout.value = { ...l, panels: l.panels.map((p) => (p.id === "種類" ? { ...p, chart: { ...p.chart, ys: y } } : p)) };
    }, ys);
    await chart(null);
    await page.waitForSelector("section[data-panel='種類'] .panelBroken");
    expect(await page.locator("section[data-panel='件数'] .number").innerText()).toMatch(/^[\d,]+ 件$/);
    await chart([]);
    await page.waitForSelector("section[data-panel='種類'] canvas");
    expect(await page.locator(".panelBroken").count()).toBe(0);
    errors.splice(before); // 渡した誤りの分
  });

  it("つながりのないデータのパネルに「絞り込み中」は付かない・撮像の機会の対象は地名で", async () => {
    await page.evaluate(([panels, data]) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.close(true);
      d.create(panels, data, [], {});
      d.runAll();
    }, [[
      panel("地域の表", "table", [0, 0, 4, 6], { data: "関心地域", text: 'SELECT "NAMED_AREA_ID","NAME" FROM "関心地域" ORDER BY "NAMED_AREA_ID"' }),
      panel("地域の数", "number", [4, 0, 2, 3], { data: "関心地域", text: 'SELECT COUNT(*) AS "件数" FROM "関心地域"', number: { value: "件数", reference: "", unit: "件" } }),
      panel("別の数", "number", [4, 3, 2, 3], { data: "別", text: 'SELECT COUNT(*) AS "件数" FROM "別"', number: { value: "件数", reference: "", unit: "件" } }),
      panel("機会", "view", [6, 0, 6, 6], { data: "関心地域", text: 'SELECT * FROM "関心地域"', view: { part: "plan_access" } }),
    ], [
      { name: "関心地域", lang: "sql", text: "SELECT * FROM TBL_NAMED_AREA", key: "NAMED_AREA_ID", time: "" },
      { name: "別", lang: "sql", text: "WITH k(\"番\") AS (VALUES (1),(2),(3)) SELECT * FROM k", key: "", time: "" },
    ]] as const);
    await settled();
    const name = await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.selectRows(d.panelById("地域の表"), [0]);
      return String((d.results.value as Record<string, { answer: { rows: unknown[][] } }>)["地域の表"].answer.rows[0][1]);
    });
    expect(name).not.toBe("");
    await expect.poll(() => page.locator("section[data-panel='地域の数'] .number").innerText()).toBe("1 件");
    expect(await page.locator("section[data-panel='地域の数']").innerText()).toContain("絞り込み中");
    expect(await page.locator("section[data-panel='別の数'] .number").innerText()).toBe("3 件");
    expect(await page.locator("section[data-panel='別の数']").innerText()).not.toContain("絞り込み中");
    await expect.poll(() => page.locator("section[data-panel='機会'] .targetText").innerText()).toBe(name);
  });

  it("ページの誤りなし", () => {
    expect(errors).toEqual([]);
  });
});
