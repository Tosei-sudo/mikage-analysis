// ダッシュボードが画像カタログを全件読まないこと（2026-12-21）: 期間があればその期間の画像だけ、期間も条件もなければ直近 90 日だけを
// サーバーへ聞き、画面に「直近 90 日」と「すべて読む」を出す。読み直すのは、期間を読んだ範囲の外へ広げたときだけ。
// 「期間の列」を決めたデータは、画像カタログのほかの表も期間の行だけを聞く（2026-12-22）。
// 模擬サーバーの画像カタログと観測記録に、200 日前の画像と記録などを足す（終わりに消す。ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const CATALOG = `http://127.0.0.1:${process.env.MOCK_PORT || 8790}/arcgis/rest/services/Catalog/FeatureServer/0`;
const OBS = CATALOG.replace("/Catalog/", "/Observations/");
const OLD = "E2E-OLD-IMAGE";
const [OBS_OLD, OBS_NEW] = ["E2E-OBS-OLD", "E2E-OBS-NEW"];
const DAY = 86_400_000;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** 画像カタログ・観測記録の行を読んだ要求の WHERE（件数だけ・レイヤーの情報は除く）。 */
let asked: string[] = [];
let askedObs: string[] = [];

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

type State = Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: State; sql: State } };

/** 模擬サーバーに書く（テストの準備と後片付けだけ。ページは書かない）。 */
async function edit(form: Record<string, string>, layer = CATALOG): Promise<void> {
  expect((await fetch(`${layer}/applyEdits`, { method: "POST", body: new URLSearchParams({ f: "json", ...form }) })).ok).toBe(true);
}
async function added(layer: string, where: string): Promise<number[]> {
  const q = new URLSearchParams({ where, outFields: "OBJECTID", returnGeometry: "false", f: "json" });
  return ((await (await fetch(`${layer}/query?${q}`)).json()) as { features: { attributes: { OBJECTID: number } }[] }).features.map((f) => f.attributes.OBJECTID);
}

/** 日本時間の「今日から n 日前」（YYYY-MM-DD）。 */
const day = (n: number) => new Date(Date.now() + 9 * 3_600_000 - n * DAY).toISOString().slice(0, 10);

const settled = () => page.waitForFunction(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const done = (r: unknown) => Object.values(r as Record<string, { state: string }>).every((x) => x.state !== "running") && !document.querySelector(".partWait");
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
  await edit({ adds: JSON.stringify([[OBS_OLD, 200], [OBS_NEW, 2]].map(([id, n]) => ({ geometry: { x: 139.7, y: 35.6 }, attributes: { OBS_ID: id, KIND: "E2E", IMAGE_TIME: Date.now() - Number(n) * DAY } }))) }, OBS);
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    const list = r.url().startsWith(`${CATALOG}/query`) ? asked : r.url().startsWith(`${OBS}/query`) ? askedObs : null;
    if (!list) return;
    const form = new URLSearchParams(r.postData() ?? new URL(r.url()).search);
    if (form.get("returnCountOnly") !== "true") list.push(form.get("where") ?? "");
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
});
beforeEach(() => { asked = []; askedObs = []; });
afterAll(async () => {
  await browser?.close();
  server?.kill();
  for (const [layer, where] of [[CATALOG, `IMG_ID = '${OLD}'`], [OBS, `OBS_ID IN ('${OBS_OLD}', '${OBS_NEW}')`]]) {
    const ids = await added(layer, where);
    if (ids.length) await edit({ deletes: ids.join(",") }, layer);
  }
});

describe("画像カタログは要る範囲だけ読む", () => {
  it("「すべて読む」で読めなければ（上限を超えたなど）、直近だけに戻す", async () => {
    // 条件のない読み込みだけを断る（行の数の上限を超えたときと同じく、すべての読み込みに失敗）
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
      await notes.nth(i).getByRole("button", { name: "すべて読み込み" }).click();
      await expect.poll(() => page.locator("body").innerText()).toContain(`「${["画像", "枚数"][i]}」: すべての読み込みに失敗`);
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
    await note.getByRole("button", { name: "すべて読み込み" }).click();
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
    await note.getByRole("button", { name: "すべて読み込み" }).click();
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
    // 前の期間に戻す: 今あるのは古い期間の行だけなので、読み直す（サーバーには聞かず、覚えた答えから）
    await setPeriod("30d");
    expect(await ids()).toEqual(month);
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

  describe("ほかの表（期間の列を決めたデータ）", () => {
    const LIST = { ...PANEL, data: "記録", text: "SELECT OBS_ID FROM 記録 WHERE KIND = 'E2E' ORDER BY 1" };
    /** データ「記録」のダッシュボード（data は「期間の列」などの設定）。 */
    async function openObs(period: string, data: Record<string, unknown>, panels: Record<string, unknown>[] = [LIST], text = "SELECT * FROM TBL_OBSERVATION"): Promise<void> {
      askedObs = [];
      await page.evaluate(([v, ps, x, t, url]) => {
        const { dash: d, sql } = (window as unknown as Win).__analysis;
        sql.forgetTables([url]);
        d.create((ps as Record<string, unknown>[]).map((p) => ({ ...(d.blankPanel("table") as object), ...p })), [{ name: "記録", lang: "sql", text: t, key: "OBS_ID", ...(x as object) }], [], { period: v });
      }, [period, panels, data, text, OBS] as const);
      await settled();
    }
    const TIME = { time: "IMAGE_TIME" };

    it("期間の行だけを読む。広げたときと、前の期間に戻したときに読み直す", async () => {
      await openObs("30d", TIME);
      expect(askedObs).toEqual([expect.stringContaining(`IMAGE_TIME >= TIMESTAMP '${day(30)} 00:00:00'`)]);
      expect(await ids()).toEqual([OBS_NEW]);
      expect(await page.locator(".recentOnly").count()).toBe(0);
      askedObs = [];
      await setPeriod("7d");
      expect(await ids()).toEqual([OBS_NEW]);
      expect(askedObs).toEqual([]);
      await setPeriod(`${day(210)}~${day(190)}`);
      expect(await ids()).toEqual([OBS_OLD]);
      await setPeriod("7d");
      expect(await ids()).toEqual([OBS_NEW]);
      expect(askedObs).toHaveLength(2);
      // すべて: 全件（画像カタログのように直近だけにはしない）
      askedObs = [];
      await setPeriod("all");
      expect(await ids()).toEqual([OBS_NEW, OBS_OLD]);
      expect(askedObs).toEqual([expect.not.stringContaining("TIMESTAMP")]);
      await setPeriod("30d");
      expect(await ids()).toEqual([OBS_NEW]);
      expect(askedObs).toHaveLength(1);
    });

    it("WITH で書いたデータも、期間と SQL の条件を元の表へ送る", async () => {
      await openObs("30d", { time: "撮像" }, [LIST], "WITH w AS (SELECT OBS_ID, KIND, IMAGE_TIME AS 撮像 FROM TBL_OBSERVATION) SELECT * FROM w WHERE KIND = 'E2E'");
      expect(await ids()).toEqual([OBS_NEW]);
      expect(askedObs).toHaveLength(1);
      expect(askedObs[0]).toContain("KIND = 'E2E'");
      expect(askedObs[0]).toContain(`IMAGE_TIME >= TIMESTAMP '${day(30)} 00:00:00'`);
    });

    it("期間の外の行も要るときは、全件を読む", async () => {
      // 期間の列を決めていない
      await openObs("30d", {});
      expect(askedObs[0]).not.toContain("TIMESTAMP");
      // 前の記録からの間隔（期間の前の記録との差）
      const gap = { name: "間隔", kind: "gap", from: "IMAGE_TIME", to: "", by: "KIND", unit: "day" };
      await openObs("30d", { ...TIME, calc: [gap] }, [{ ...LIST, text: "SELECT ROUND(間隔) FROM 記録 WHERE KIND = 'E2E'" }]);
      expect(askedObs[0]).not.toContain("TIMESTAMP");
      expect(await ids()).toEqual(["198"]);
      // 期間の列を、読んだあとで「なし」にした
      await openObs("30d", TIME);
      expect(await ids()).toEqual([OBS_NEW]);
      await page.evaluate(() => {
        const d = (window as unknown as Win).__analysis.dash;
        const l = d.layout.peek() as { data: object[]; links: unknown };
        d.setDataDefs(l.data.map((x) => ({ ...x, time: "-" })), l.links);
      });
      await settled();
      expect(await ids()).toEqual([OBS_NEW, OBS_OLD]);
    });
  });

  it("読むだけ・誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
