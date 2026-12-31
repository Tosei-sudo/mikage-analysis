// 衛星の今の位置・更新の間隔・1 つの地図に複数のレイヤー（2026-12-19）。衛星カタログは模擬サーバーのサンプル
// （OPT-X1・X2 光学、SAR-Y1・Y2 SAR。TLE は起動日の前日元期）。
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
/** ArcGIS で記録を読んだ数（query）・衛星カタログのレイヤーの情報を聞いた数。 */
let asked = 0;
let infos = 0;
/** 衛星カタログのレイヤーの情報の更新日時（模擬サーバーは言わないので、ここで足す）。 */
let edited = 1_000_000;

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
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][]; at: number } }>;
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const col = (r: R, id: string, c: string) => r[id].answer!.rows.map((x) => x[r[id].answer!.columns.indexOf(c)]);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    if (/\/query\b/.test(r.url()) || /\bmikage\/esri\b/.test(r.url())) asked++;
    if (/Satellites\/FeatureServer\/0$/.test(r.url())) infos++;
  });
  await page.route(/Satellites\/FeatureServer\/0$/, async (route) => {
    const res = await route.fetch();
    const info = await res.json();
    await route.fulfill({ response: res, json: { ...info, editingInfo: { lastEditDate: edited } } });
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("衛星の今の位置", () => {
  it("テンプレート: 衛星の条件・地図（今見える範囲と今の位置）・3D マップ（先 60 分の軌道と今の位置）・一覧（緯度・経度・高度・TLE の元期）", async () => {
    await page.click("#dashTemplates");
    await page.click(".dashTemplate[data-template=satellites]");
    await page.waitForSelector("section[data-panel=t3]");
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["衛星"]?.state === "done", null, { timeout: 60_000 });
    // 衛星の条件の木（衛星カタログ・衛星名の対応表・障害情報を読み終えると、シリーズの段が出る）
    await page.waitForSelector("section[data-panel=t1] [role=checkbox][aria-label=OPT-X]", { timeout: 60_000 });
    await settled();
    const r = await results();
    expect(Object.entries(r).filter(([, x]) => x.error)).toEqual([]);
    for (const id of ["t2", "t4", "t4~now"]) expect(col(r, id, "衛星").sort(), id).toEqual(["OPT-X1", "OPT-X2", "SAR-Y1", "SAR-Y2"]);
    expect(Object.keys(r).filter((k) => /^t[24]/.test(k)).sort()).toEqual(["t2", "t2~now", "t4", "t4~now"]);
    // 3D マップ: 軌道の線と今の位置を、衛星の高度に
    expect(col(r, "t4", "SHAPE").every((s) => /^(MULTI)?LINESTRING \(/.test(String(s)))).toBe(true);
    for (const h of [...col(r, "t4", "高度（m）"), ...col(r, "t4~now", "高度（m）")]) expect(Number(h)).toBeGreaterThan(200_000);
    // 今の位置に名札。時刻によっては 4 機とも地球の裏にいる（裏の名札は出ない）ので、1 機のいる側へ地球を回して見る
    const [name, lon, lat] = col(r, "t4~now", "SHAPE").map((w, i): [string, number, number] => {
      const [x, y] = /^POINT Z? ?\(([-\d.]+) ([-\d.]+)/.exec(String(w))!.slice(1).map(Number);
      return [String(col(r, "t4~now", "衛星")[i]), x, y];
    }).sort((x, y) => Math.abs(x[2]) - Math.abs(y[2]))[0];
    await page.waitForFunction(([name, lon, lat]) => {
      const m = (window as unknown as { __analysis: { open3d: Map<string, { state: () => { labels: string[] }; fitLonLat: (box: number[]) => void }> } }).__analysis.open3d.get("t4");
      m?.fitLonLat([lon - 20, Math.max(-80, lat - 15), lon + 20, Math.min(80, lat + 15)]);
      return m?.state().labels.some((x) => x.includes(name));
    }, [name, lon, lat] as [string, number, number], { timeout: 30_000, polling: 500 });
    expect(col(r, "t2~now", "SHAPE").every((s) => /^POINT \(/.test(String(s)))).toBe(true);
    // 今見える範囲（SAT_REACH。衛星カタログを読んでから）: SAR は右だけ見る真横の線（最小〜最大のオフナディア角）、光学は夜ならなし
    await expect.poll(async () => col(await results(), "t2", "SHAPE").filter(Boolean).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const reach = await results();
    const sar = col(reach, "t2", "衛星").map((n, i) => [n, col(reach, "t2", "SHAPE")[i]]).filter(([n]) => String(n).startsWith("SAR"));
    expect(sar.map(([, w]) => /^(MULTI)?LINESTRING \(/.test(String(w)))).toEqual([true, true]);
    expect(col(r, "t3", "種別").sort()).toEqual(["SAR", "SAR", "光学", "光学"]);
    for (const h of col(r, "t3", "高度（km）")) expect(Number(h)).toBeGreaterThan(200);
    // 模擬サーバーの TLE は前日の元期: 古い TLE の色は付かない
    for (const d of col(r, "t3", "TLE の経過日数")) expect(Number(d)).toBeLessThan(14);
    // 凡例: 今見える範囲と今の位置だけ、種別の色
    const legend = await page.locator("section[data-panel=t2] .mapLegend").innerText();
    expect(legend).toContain("衛星の位置: 現在見える範囲");
    expect(legend).toContain("現在の位置");
    expect(legend).not.toMatch(/軌跡|90 分/);
    expect(legend).toContain("SAR");
  });

  it("更新の間隔: ページの中で計算し直す（ArcGIS から読まない）。位置が進む", async () => {
    const before = await results();
    const lat0 = col(before, "t3", "緯度");
    const n = asked;
    // 今の位置（1 秒ごと）が変わる。答えの時刻（地図を寄せ直すかの目安）はそのまま
    const shape0 = String(col(before, "t2~now", "SHAPE")[0]);
    await page.waitForFunction((s) => {
      const a = ((window as unknown as Win).__analysis.dash.results.value as R)["t2~now"].answer!;
      return String(a.rows[0][a.columns.indexOf("SHAPE")]) !== s;
    }, shape0, { timeout: 10_000 });
    await page.waitForTimeout(2500);
    const after = await results();
    expect(col(after, "t3", "緯度")).not.toEqual(lat0);
    expect(after["t2~now"].answer!.at).toBe(before["t2~now"].answer!.at);
    expect(asked).toBe(n);
    // 編集の窓を開いている間は止める
    const ticks = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.beats.value as { ticks: unknown[] }).ticks.length);
    expect(await ticks()).toBe(5);
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.editorPanel.value = (d.layout.value as { panels: { id: string }[] }).panels.find((p) => p.id === "t2");
    });
    expect(await ticks()).toBe(0);
  });

  it("読み直す間隔: レイヤーの情報（更新日時）を先に聞いて、変わったときだけ読み直す", async () => {
    const reload = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.reloadIfChanged("衛星") as Promise<void>);
    let [n, i] = [asked, infos];
    await reload();
    expect(infos).toBeGreaterThan(i);
    expect(asked).toBe(n);
    edited += 1000;
    [n, i] = [asked, infos];
    await reload();
    await expect.poll(() => asked).toBeGreaterThan(n);
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>)["衛星"]?.state === "done");
    await settled();
    expect(col(await results(), "t3", "衛星")).toHaveLength(4);
  });

  it("パネルの編集: 描き方・重ねるレイヤー（題・元・問い・更新の間隔）を変える", async () => {
    const boxes = page.locator("section.mapLayer");
    await boxes.first().waitFor();
    expect(await boxes.count()).toBe(1);
    const box = boxes.nth(0);
    expect(await box.locator("input[aria-label=レイヤーの題]").inputValue()).toBe("現在の位置");
    expect(await box.locator("select[aria-label=レイヤーの更新の間隔]").inputValue()).toBe("1");
    expect(await page.inputValue("select[aria-label=更新の間隔]")).toBe("1");
    expect(await page.inputValue("select[aria-label=描き方]")).toBe("area");
    await page.click("button:has-text('レイヤーを追加')");
    const added = page.locator("section.mapLayer").nth(1);
    await added.locator("input[aria-label=レイヤーの題]").fill("真下の点（30 分後）");
    await added.locator("textarea[aria-label=レイヤーの問い]").fill(`SELECT "衛星", "種別", SAT_POINT("TLE1", "TLE2", DATETIME(NOW(), '+30 minutes')) AS "SHAPE" FROM "衛星"`);
    await added.locator("select[aria-label=レイヤーの更新の間隔]").selectOption("5");
    await added.locator("button:has-text('試しに実行')").click();
    await expect.poll(() => added.locator(".note").last().innerText()).toContain("4 行");
    await added.locator("select[aria-label=描き方]").selectOption("point");
    await page.click("#panelApply");
    await settled();
    const r = await results();
    expect(col(r, "t2~l2", "SHAPE").every((s) => /^POINT \(/.test(String(s)))).toBe(true);
    const p = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; layers?: { id: string; tick?: number; map: { draw: string }[] }[] }[] }).panels.find((x) => x.id === "t2")!);
    expect(p.layers!.map((l) => [l.id, l.tick, l.map[0]?.draw])).toEqual([["now", 1, "point"], ["l2", 5, "point"]]);
    expect(await page.locator("section[data-panel=t2] .mapLegend").innerText()).toContain("真下の点（30 分後）");
  });

  it("衛星の条件で絞る: 地図の見える範囲・今の位置、3D マップの軌道、一覧が選んだ衛星だけに", async () => {
    await page.locator("section[data-panel=t1] [role=checkbox][aria-label=SAR]").click();
    await settled();
    await expect.poll(async () => col(await results(), "t2~now", "衛星").sort()).toEqual(["SAR-Y1", "SAR-Y2"]);
    const r = await results();
    for (const x of ["t2", "t4", "t4~now"]) expect(col(r, x, "衛星").sort(), x).toEqual(["SAR-Y1", "SAR-Y2"]);
    expect(col(r, "t3", "衛星").sort()).toEqual(["SAR-Y1", "SAR-Y2"]);
    await page.locator("section[data-panel=t1] [role=checkbox][aria-label=SAR]").click();
    await settled();
    await expect.poll(async () => col(await results(), "t3", "衛星").length).toBe(4);
  });

  it("パネルを追加 ▸ MIKAGE ▸ 衛星の位置: 同じデータ「衛星」で地図を足す（前後 15 分の軌跡・今から 90 分に見える範囲も）", async () => {
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:text-is('衛星の位置')");
    await settled();
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string }[]; panels: { id: string; title: string; data: string; layers?: unknown[] }[] });
    expect(l.data.map((d) => d.name)).toEqual(["衛星"]);
    const added = l.panels.filter((p) => p.title === "衛星の位置");
    expect(added).toHaveLength(2);
    const id = added.find((p) => p.id !== "t2")!.id;
    const r = await results();
    expect(r[id].answer!.rows).toHaveLength(4);
    expect(r[`${id}~now`].answer!.rows).toHaveLength(4);
    expect(r[`${id}~reach`].answer!.rows).toHaveLength(4);
    expect(col(r, id, "SHAPE").every((s) => /^(MULTI)?LINESTRING \(/.test(String(s)))).toBe(true);
    // 今から 90 分に見える範囲: SAR は面（右だけ見る帯）
    const sar90 = col(r, `${id}~reach90`, "衛星").map((n, i) => [n, col(r, `${id}~reach90`, "SHAPE")[i]]);
    expect(sar90).toHaveLength(4);
    expect(sar90.filter(([n]) => String(n).startsWith("SAR")).map(([, w]) => /^(MULTI)?POLYGON \(\(/.test(String(w)))).toEqual([true, true]);
    const legend = await page.locator(`section[data-panel=${id}] .mapLegend`).innerText();
    for (const x of ["衛星の位置: 前後 15 分の軌跡", "今後 90 分に見える範囲", "現在見える範囲", "現在の位置"]) expect(legend).toContain(x);
  });

  it("読むだけ・ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
