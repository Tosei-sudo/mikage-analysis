// ダッシュボードが画像カタログを全件読まないこと（2026-12-21）: 期間があればその期間の画像だけ、期間も条件もなければ直近 90 日だけを
// サーバーへ聞き、画面に「直近 90 日」と「すべて読む」を出す。読み直すのは、期間を読んだ範囲の外へ広げたときだけ。
// 模擬サーバーの画像カタログに 200 日前の画像を 1 枚足す（終わりに消す。ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const CATALOG = `http://127.0.0.1:${process.env.MOCK_PORT || 8790}/arcgis/rest/services/Catalog/FeatureServer/0`;
const OLD = "E2E-OLD-IMAGE";
const DAY = 86_400_000;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** 画像カタログの行を読んだ要求の WHERE（件数だけ・レイヤーの情報は除く）。 */
let asked: string[] = [];

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/\S+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

type State = Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: State; sql: State } };

/** 模擬サーバーに書く（テストの準備と後片付けだけ。ページは書かない）。 */
async function edit(form: Record<string, string>): Promise<void> {
  expect((await fetch(`${CATALOG}/applyEdits`, { method: "POST", body: new URLSearchParams({ f: "json", ...form }) })).ok).toBe(true);
}
async function oldImages(): Promise<number[]> {
  const q = new URLSearchParams({ where: `IMG_ID = '${OLD}'`, outFields: "OBJECTID", returnGeometry: "false", f: "json" });
  return ((await (await fetch(`${CATALOG}/query?${q}`)).json()) as { features: { attributes: { OBJECTID: number } }[] }).features.map((f) => f.attributes.OBJECTID);
}

/** 日本時間の「今日から n 日前」（YYYY-MM-DD）。 */
const day = (n: number) => new Date(Date.now() + 9 * 3_600_000 - n * DAY).toISOString().slice(0, 10);

const settled = () => page.waitForFunction(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const done = (r: unknown) => Object.values(r as Record<string, { state: string }>).every((x) => x.state !== "running");
  return Object.keys(d.results.value as object).length > 0 && done(d.dataResults.value) && done(d.results.value);
}, null, { timeout: 60_000 });

const PANEL = { id: "p", kind: "table", title: "一覧", data: "画像", link: "filter", text: "SELECT IMG_ID FROM 画像 ORDER BY 1", build: null };
/** 新しいダッシュボード（データ「画像」と、その一覧）。前のテストで覚えた答えは忘れる。 */
async function open(period: string, panels: Record<string, unknown>[] = [PANEL], text = "SELECT * FROM TBL_IMAGE_CATALOG"): Promise<void> {
  asked = [];
  await page.evaluate(([v, ps, t, url]) => {
    const { dash: d, sql } = (window as unknown as Win).__analysis;
    sql.forgetTables([url]);
    const data = (ps as { data: string }[]).some((p) => p.data) ? [{ name: "画像", lang: "sql", text: t, key: "IMG_ID" }] : [];
    d.create((ps as Record<string, unknown>[]).map((p) => ({ ...(d.blankPanel("table") as object), ...p })), data, [], { period: v });
  }, [period, panels, text, CATALOG] as const);
  await settled();
}
const setPeriod = async (v: string) => {
  await page.evaluate((x) => (window as unknown as Win).__analysis.dash.setPeriod(x), v);
  await settled();
};
const ids = (id = "p") => page.evaluate((x) => ((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer: { rows: unknown[][] } }>)[x].answer.rows.map((r) => String(r[0])), id);

beforeAll(async () => {
  await edit({ adds: JSON.stringify([{ attributes: { IMG_ID: OLD, ACQ_TIME: Date.now() - 200 * DAY, SENSOR_NAME: "OPT-X1", STATUS: "PUBLISHED" } }]) });
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    if (!r.url().startsWith(`${CATALOG}/query`)) return;
    const form = new URLSearchParams(r.postData() ?? new URL(r.url()).search);
    if (form.get("returnCountOnly") !== "true") asked.push(form.get("where") ?? "");
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.click("#viewDashboard");
});
beforeEach(() => { asked = []; });
afterAll(async () => {
  await browser?.close();
  server?.kill();
  const added = await oldImages();
  if (added.length) await edit({ deletes: added.join(",") });
});

describe("画像カタログは要る範囲だけ読む", () => {
  it("「すべて読む」で読めなければ（上限を超えたなど）、直近だけに戻す", async () => {
    // 条件のない読み込みだけを断る（行の数の上限を超えたときと同じく、すべては読めない）
    const refuse = async (route: Route) => {
      const form = new URLSearchParams(route.request().postData() ?? "");
      if (form.get("returnCountOnly") === "true" || /TIMESTAMP/.test(form.get("where") ?? "")) return route.fallback();
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ error: { code: 400, message: "読めない" } }) });
    };
    await page.route(`${CATALOG}/query*`, refuse);
    const direct = { ...PANEL, id: "d", data: "", title: "枚数", kind: "number", text: "SELECT COUNT(SENSOR_NAME) AS N FROM TBL_IMAGE_CATALOG" };
    await open("", [PANEL, direct]);
    const before = [await ids(), await ids("d")];
    const notes = page.locator(".recentOnly");
    expect(await notes.count()).toBe(2);
    for (const i of [0, 1]) {
      await notes.nth(i).getByRole("button", { name: "すべて読む" }).click();
      await expect.poll(() => page.locator("body").innerText()).toContain(`「${["画像", "枚数"][i]}」: すべては読めない`);
      await settled();
      await expect.poll(() => notes.count()).toBe(2);
    }
    expect([await ids(), await ids("d")]).toEqual(before);
    await page.unroute(`${CATALOG}/query*`, refuse);
  });

  it("画像カタログへ直接問うパネル: 直近だけ読み、パネルの下の「すべて読む」で全件", async () => {
    await open("", [{ ...PANEL, data: "", kind: "number", text: "SELECT COUNT(*) AS N FROM TBL_IMAGE_CATALOG" }]);
    const recent = Number((await ids())[0]);
    expect(asked[0]).toContain("TIMESTAMP");
    const note = page.locator(".recentOnly");
    expect(await note.innerText()).toContain("画像: 直近 90 日");
    await note.getByRole("button", { name: "すべて読む" }).click();
    await expect.poll(async () => Number((await ids())[0])).toBeGreaterThan(recent);
    expect(await note.count()).toBe(0);
  });

  it("期間なし: 直近 90 日だけ読み、「すべて読む」で全件", async () => {
    await open("");
    expect(asked).toHaveLength(1);
    // 90 日前の日本時間 0 時（UTC では前の日の 15 時）から
    expect(asked[0]).toContain(`ACQ_TIME >= TIMESTAMP '${day(90)} 15:00:00'`);
    expect(await ids()).not.toContain(OLD);
    const note = page.locator(".dashLink .recentOnly");
    expect(await note.innerText()).toContain("直近 90 日");
    await note.getByRole("button", { name: "すべて読む" }).click();
    await expect.poll(() => ids()).toContain(OLD);
    await settled();
    expect(asked[asked.length - 1]).not.toContain("TIMESTAMP");
    expect(await note.count()).toBe(0);
  });

  it("期間あり: その期間だけ読む。せばめても・範囲の中でも読み直さず、広げたときだけ読み直す", async () => {
    await open("30d");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`ACQ_TIME >= TIMESTAMP '${day(30)} 00:00:00'`); // 両側に 1 日ずつ広げる
    expect(await page.locator(".recentOnly").count()).toBe(0);
    const month = await ids();
    asked = [];
    await setPeriod("7d");
    expect((await ids()).length).toBeLessThanOrEqual(month.length);
    await setPeriod("30d");
    expect(await ids()).toEqual(month);
    expect(asked).toEqual([]);
    // 古い期間: その期間だけを読む
    await setPeriod(`${day(210)}~${day(190)}`);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`ACQ_TIME >= TIMESTAMP '${day(211)} 00:00:00' AND ACQ_TIME < TIMESTAMP '${day(188)} 00:00:00'`);
    expect(await ids()).toEqual([OLD]);
    // すべて: 直近 90 日だけ
    await setPeriod("all");
    expect(await page.locator(".dashLink .recentOnly").innerText()).toContain("直近 90 日");
    expect(await ids()).not.toContain(OLD);
  });

  it("条件のある問い・期間を使わないパネル", async () => {
    // 自分の条件があれば、書いたとおり（直近だけにしない）
    await open("", [PANEL], `SELECT * FROM TBL_IMAGE_CATALOG WHERE IMG_ID = '${OLD}'`);
    expect(await ids()).toEqual([OLD]);
    expect(await page.locator(".recentOnly").count()).toBe(0);
    // カレンダー（期間で絞らない）があれば、期間の外の直近も読む
    await open("7d", [PANEL, { ...PANEL, id: "c", kind: "calendar", title: "暦", text: "SELECT * FROM 画像" }]);
    expect(asked[0]).toContain(`ACQ_TIME >= TIMESTAMP '${day(90)} 15:00:00'`);
    expect(await page.locator(".dashLink .recentOnly").innerText()).toContain("直近 90 日");
  });

  it("読むだけ・誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
