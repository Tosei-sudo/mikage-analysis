// ダッシュボードの表示の部品「時計」（2026-12-22）: 「パネルを追加」から置く、編集の窓で都市を足して世界時計にする、
// 時刻が進む・針が合う、大きさを変えてもはみ出さない、暗い画面、PC の時刻設定が違っても同じ時刻。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
/** 2026-12-22 10:08:36（日本時間）。 */
const NOW = Date.UTC(2026, 11, 22, 1, 8, 36);
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];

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
type View = { part: string; opts?: { clocks?: { zone: string; name?: string }[]; [k: string]: unknown } };
type PanelOf = { id: string; title: string; view?: View };
const panels = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.peek() as unknown as { panels: PanelOf[] }).then((l) => l.panels);

const WORLD = [{ zone: "Asia/Tokyo" }, { zone: "UTC" }, { zone: "Asia/Shanghai" }, { zone: "Europe/Moscow" }, { zone: "Europe/London" }, { zone: "America/New_York", name: "ワシントン" }];
let putCount = 0;
/** 時計のパネルを置く（置き直す）。id は毎回変える: 同じ id だと、描き直す前の古い並びをつかんで、たまに落ちた。 */
async function put(opts: Record<string, unknown>, w: number, h: number): Promise<void> {
  const id = `clock${++putCount}`;
  await page.evaluate(([o, pw, ph, pid]) => {
    const d = (window as unknown as Win).__analysis.dash;
    for (const p of (d.layout.peek() as { panels: { id: string }[] }).panels) d.removePanel(p.id);
    const p = d.blankPanel("view") as Record<string, unknown>;
    d.putPanel({ ...p, id: pid, title: "世界時計", x: 0, y: 0, w: pw, h: ph, data: "", text: "", build: null, view: { part: "clock", opts: o } });
  }, [opts, w, h, id] as const);
  await page.waitForSelector(`[data-panel="${id}"] .clockView .clockItem`);
}
const texts = (sel: string) => page.locator(`.clockView ${sel}`).allTextContents();
/** 時計がパネルからはみ出していないか（縦・横のスクロールなし、名前と時刻が切れない）。 */
const spill = () => page.evaluate(() => {
  const v = document.querySelector(".clockView")!;
  const box = v.getBoundingClientRect();
  return {
    scroll: v.scrollHeight - v.clientHeight, side: v.scrollWidth - v.clientWidth,
    out: [...v.querySelectorAll(".clockTime, .clockFace, .clockDate, .clockDiff")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1;
    }).length,
    cut: [...v.querySelectorAll(".clockName")].filter((e) => e.scrollWidth > e.clientWidth + 1).length,
  };
});
const FITS = { scroll: 0, side: 0, out: 0, cut: 0 };

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  // PC の時刻設定がロサンゼルスでも、時計は選んだ時間帯で
  page = await browser.newPage({ viewport: { width: 1400, height: 950 }, timezoneId: "America/Los_Angeles" });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.clock.install({ time: NOW - 600_000 });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.create([], []));
  await page.waitForSelector("#dashAddPanel");
}, 90_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("時計の部品", () => {
  it("「パネルを追加」から置くと東京のアナログ。編集の窓で都市を探して足す・まとめて足す・並べ替える・消す", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-clock");
    await page.waitForSelector(".clockView[data-face=analog][data-count='1']");
    expect(await texts(".clockName")).toEqual(["東京"]);
    await page.click("button[aria-label='パネル「時計」の操作']");
    await page.click("text=編集…");
    // 時計を足す → 国の名前で探して選ぶ
    await page.click(".clockAdd");
    await page.fill("input[aria-label='時間帯の検索']", "うくらいな");
    expect(await page.locator(".clockChoice").allTextContents()).toEqual([expect.stringMatching(/^キーウ（ウクライナ）UTC\+[23]/)]);
    await page.press("input[aria-label='時間帯の検索']", "Enter");
    // 決まった時差。自分の名前を付ける
    await page.click(".clockAdd");
    await page.fill("input[aria-label='時間帯の検索']", "UTC+5:30");
    await page.locator(".clockChoice[data-zone='+05:30']").click();
    await page.fill("input[aria-label='3 番目の名前']", "現地");
    await page.click("button[aria-label='3 番目を上へ']");
    await page.click(".clockWorld");
    expect(await page.locator(".clockRow").count()).toBe(8);
    await page.click("button[aria-label='8 番目を削除']");
    await page.selectOption("select[aria-label='見た目']", "digital");
    await page.click("#panelApply");
    await page.waitForSelector(".clockView[data-face=digital][data-count='7']");
    expect(await texts(".clockName")).toEqual(["東京", "現地", "キーウ", "UTC", "北京", "モスクワ", "ロンドン"]);
    const p = (await panels()).find((x) => x.view?.part === "clock")!;
    expect(p.view!.opts).toEqual({
      face: "digital",
      clocks: [{ zone: "Asia/Tokyo" }, { zone: "+05:30", name: "現地" }, { zone: "Europe/Kyiv" }, { zone: "UTC" }, { zone: "Asia/Shanghai" }, { zone: "Europe/Moscow" }, { zone: "Europe/London" }],
    });
  }, 60_000);

  it("世界時計: 時間帯ごとの時刻・日付・時差・昼夜。1 秒ごとに進み、針も合う", async () => {
    await page.clock.pauseAt(NOW);
    await put({ clocks: WORLD }, 12, 4);
    expect(await texts(".clockName")).toEqual(["東京", "UTC", "北京", "モスクワ", "ロンドン", "ワシントン"]);
    await expect.poll(() => texts(".clockTime")).toEqual(["10:08", "01:08", "09:08", "04:08", "01:08", "20:08"]);
    expect(await texts(".clockDate")).toEqual(["12/22（火）", "12/22（火）", "12/22（火）", "12/22（火）", "12/22（火）", "12/21（月）"]);
    expect(await texts(".clockDiff")).toEqual(["−9 時間", "−1 時間", "−6 時間", "−9 時間", "−14 時間・前日"]);
    expect(await page.locator(".clockItem").evaluateAll((l) => l.map((x) => (x as HTMLElement).dataset.night))).toEqual(["false", "true", "false", "true", "true", "true"]);
    const hands = () => page.locator(".clockItem").first().locator("line[data-hand]").evaluateAll((l) => l.map((x) => x.getAttribute("transform")));
    expect(await hands()).toEqual(["rotate(304)", "rotate(51.6)", "rotate(216)"]);
    await page.clock.runFor(1100);
    await expect.poll(async () => (await hands())[2]).toBe("rotate(222)");
    await page.clock.runFor(24_000);
    await expect.poll(() => texts(".clockTime")).toEqual(["10:09", "01:09", "09:09", "04:09", "01:09", "20:09"]);
  }, 60_000);

  it("秒なし・12 時間・日付と時差なし。秒がなくても分は進む", async () => {
    await put({ face: "digital", clocks: WORLD.slice(0, 2), sec: false, date: false, diff: false, night: false, h12: true }, 6, 3);
    const before = await texts(".clockTime");
    expect(before.map((x) => x.slice(0, 2))).toEqual(["午前", "午前"]);
    expect(await page.locator(".clockView .clockSecond, .clockView .clockDate, .clockView .clockDiff, .clockView svg").count()).toBe(0);
    await page.clock.runFor(60_000);
    await expect.poll(() => texts(".clockTime")).not.toEqual(before);
  }, 60_000);

  it("パネルの大きさを変えても、はみ出さず・切れない（文字の幅の広いフォントでも）", async () => {
    // フォントは PC でちがう: 文字の間を広げて、幅の広いフォントの代わりに
    const wide = await page.addStyleTag({ content: ".wideFont .clockView * { letter-spacing: 0.1em; }" });
    for (const font of ["", "wideFont"]) {
      await page.evaluate((c) => { document.body.classList.toggle("wideFont", Boolean(c)); }, font);
      for (const face of ["analog", "digital"]) {
        for (const [w, h] of [[12, 4], [6, 6], [4, 8], [3, 14], [12, 12]]) {
          await put({ face, clocks: WORLD }, w, h);
          await expect.poll(spill, { message: `${font} ${face} ${w}×${h}` }).toEqual(FITS);
        }
        await put({ face, clocks: WORLD.slice(0, 1) }, 3, 4);
        await expect.poll(spill, { message: `${font} ${face} 1 つ` }).toEqual(FITS);
        await put({ face, clocks: WORLD.slice(0, 3) }, 2, 5);
        await expect.poll(spill, { message: `${font} ${face} 小さなパネル` }).toEqual(FITS);
      }
    }
    await page.evaluate(() => document.body.classList.remove("wideFont"));
    await wide.evaluate((e) => (e as Element).remove());
    // 1 秒進んでも並びは動かない
    const box = () => page.locator(".clockItem").evaluateAll((l) => l.map((x) => { const r = x.getBoundingClientRect(); return [r.x, r.y, r.width].map(Math.round); }));
    await put({ face: "digital", clocks: WORLD }, 4, 8);
    const was = await box();
    await page.clock.runFor(5000);
    expect(await box()).toEqual(was);
  }, 90_000);

  it("ブラウザが知らない時間帯は理由を出し、ほかの時計は動く。ArcGIS・MIKAGE に書かない・エラーなし", async () => {
    await put({ clocks: [{ zone: "Asia/Tokyo" }, { zone: "Mars/Olympus" }] }, 6, 5);
    expect(await texts(".clockDiff")).toEqual(["時間帯が不明"]);
    expect((await texts(".clockTime"))[1]).toBe("--:--");
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  }, 30_000);
});
