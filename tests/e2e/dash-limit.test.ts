// ダッシュボードの「表示の上限」（2026-12-25 tsudo「設定しだいでは、機密区分を設定しておいて、それを超えるデータは出さない」→「1 件ごとに除く」）:
// 設定の窓で決めて保存すると、上限を超える行が集計・表・グラフ・SPARQL・MIKAGE に聞く部品の前に除かれ、表ごと超える表のパネルと 1 件ごとに
// 除けない部品は「表示なし」。上限を外せば元のとおりで、SQL の画面は変わらない。設定ファイルに classification を足した MIKAGE のページで確かめる。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const HEAD = "上限の試し";
/** 観測記録・参考情報は社外秘（1 件ごとに上がる）、イベントは表ごと極秘。 */
const SETTINGS = {
  levels: [
    { code: "1", name: "社外秘", mark: "【社外秘】", color: "#1d4ed8" }, { code: "2", name: "秘密", mark: "【秘】", color: "#c2410c" }, { code: "3", name: "極秘", mark: "【極秘】", color: "#991b1b" },
  ],
  categories: [{ code: "B", name: "営業情報", mark: "営業" }, { code: "T", name: "技術情報", mark: "技術" }],
  default: "社外秘",
  tables: { TBL_EVENT: "極秘" },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Win = { __analysis: Record<string, Any> };

const tmp = mkdtempSync(join(tmpdir(), "mikage-limit-"));
const errors: string[] = [];
/** 足した行を消す。 */
const undo: (() => Promise<void>)[] = [];
let config = "";
let server: ChildProcess;
let browser: Browser;
let page: Page;
/** 観測記録の数。 */
let total = 0;

function start(): Promise<string> {
  const base = inject("config");
  config = join(dirname(base), "config.limit.jsonc");
  writeFileSync(config, readFileSync(base, "utf-8").replace("{", `{\n  "classification": ${JSON.stringify(SETTINGS)},`));
  server = spawn(process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
    ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config, "--audit-folder", join(tmp, "audit")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

async function ask<T>(path: string, body?: unknown): Promise<T> {
  const [ok, text] = await page.evaluate(async ([to, data]) => {
    const res = await fetch(`mikage/dashboards/${to}`, data === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    return [res.ok, await res.text()] as const;
  }, [path, body] as const);
  if (!ok) throw new Error(`${path}: ${text}`);
  return JSON.parse(text) as T;
}
const layerUrl = (table: string) => page.evaluate((t) => ((window as unknown as Win).__analysis.sql.tables.value as { name: string; url: string }[]).find((x) => x.name === t)!.url, table);
async function esri<T>(url: string, form: Record<string, string>): Promise<T> {
  return await (await fetch(url, { method: "POST", body: new URLSearchParams({ f: "json", ...form }) })).json() as T;
}
/** 観測記録を写して増やす（終わったら消す: 模擬サーバーはほかのテストも使う）。区分だけが違う行にする。 */
async function addRecords(marks: [string | null, string | null][]): Promise<void> {
  const url = await layerUrl("TBL_OBSERVATION");
  const { features: [like] } = await esri<{ features: { attributes: Record<string, unknown>; geometry?: object }[] }>(`${url}/query`, { where: "OBJECTID = 1", outFields: "*" });
  const adds = marks.map(([SECURITY_LEVEL, SECURITY_CATEGORY], i) => {
    const { OBJECTID: _, GLOBALID: _g, GlobalID: _h, ...attributes } = like.attributes;
    return { ...like, attributes: { ...attributes, OBS_ID: `LIMIT-${i}`, SECURITY_LEVEL, SECURITY_CATEGORY } };
  });
  const did = await esri<{ addResults: { success: boolean; objectId: number }[] }>(`${url}/applyEdits`, { adds: JSON.stringify(adds) });
  expect(did.addResults.map((x) => x.success)).toEqual(marks.map(() => true));
  undo.push(async () => { await esri(`${url}/applyEdits`, { deletes: did.addResults.map((x) => x.objectId).join(",") }); });
}

const panel = (id: string, kind: string, at: [number, number, number, number], more: object) => ({ id, kind, title: id, x: at[0], y: at[1], w: at[2], h: at[3], lang: "sql", text: "", ...more });
const body = (id: string) => page.locator(`section[data-panel="${id}"]`);
const band = () => page.evaluate(() => document.querySelector<HTMLElement>("#app > .levelBand")?.dataset.level ?? null);
const count = (id: string) => page.evaluate((p) => Number(Object.values((window as unknown as Win).__analysis.dash.results.value[p].answer.rows[0])[0]), id);
/** すべてのパネルが答えを出すまで待つ。 */
const settled = () => page.waitForFunction(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const asks = d.layout.value.panels.filter((p: Any) => p.text);
  return asks.length && asks.every((p: Any) => ["done", "error"].includes(d.results.value[p.id]?.state)) && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
async function openBoard(title: string): Promise<void> {
  if (await page.locator("button[aria-label=一覧に戻る]").count()) await page.click("button[aria-label=一覧に戻る]");
  await page.click(`.dashItem:has-text("${HEAD} ${title}")`);
  await page.waitForFunction((t) => document.querySelector("#dashTitle")?.textContent === t, `${HEAD} ${title}`);
  await settled();
}

beforeAll(async () => {
  browser = await chromium.launch({ env: { ...process.env, LANG: "C.UTF-8" } });
  page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(await start());
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  const url = await layerUrl("TBL_OBSERVATION");
  await addRecords([[null, null], ["2", "T"], ["2", "B"], ["3", null], ["一覧にない区分", null]]);
  total = (await esri<{ count: number }>(`${url}/query`, { where: "1=1", returnCountOnly: "true" })).count;
  const rows = { name: "記録", lang: "sql", text: "SELECT OBS_ID, KIND, IMAGE_TIME, SECURITY_LEVEL FROM TBL_OBSERVATION", key: "" };
  await ask("save", { title: `${HEAD} 記録`, shared: true, layout: { format: "mikage-dashboard", version: 1, data: [rows], panels: [
    panel("件数", "number", [0, 0, 3, 3], { data: "記録", text: "SELECT COUNT(*) AS N FROM 記録", number: { value: "N", reference: "", unit: "件" } }),
    panel("種別", "table", [3, 0, 5, 3], { text: "SELECT KIND, COUNT(*) AS N FROM TBL_OBSERVATION GROUP BY 1" }),
    panel("区分", "table", [8, 0, 4, 3], { data: "記録", text: "SELECT SECURITY_LEVEL, COUNT(*) AS N FROM 記録 GROUP BY 1" }),
    panel("イベント", "table", [0, 3, 4, 3], { text: "SELECT EVENT_ID, EVENT_NAME FROM TBL_EVENT" }),
    panel("三つ組", "table", [4, 3, 4, 3], { lang: "sparql", text: "SELECT (COUNT(?o) AS ?N) WHERE { ?o a 種類:観測記録 }" }),
    panel("引き継ぎ", "input", [8, 3, 4, 6], { input: { part: "handover" } }),
    panel("時計", "view", [0, 6, 4, 3], { view: { part: "clock" } }),
    panel("参考情報", "input", [0, 9, 8, 8], { data: "記録", text: "SELECT * FROM 記録", input: { part: "reference" } }),
    panel("衛星", "view", [4, 6, 4, 3], { view: { part: "sat_pass" } }),
  ] } });
});
afterAll(async () => {
  for (const back of undo.reverse()) await back().catch(() => {});
  const v = await ask<{ items: { id: string; title: string; revision: number; mine: boolean }[] }>("list").catch(() => ({ items: [] }));
  for (const x of v.items) if (x.mine && x.title.startsWith(HEAD)) await ask("delete", { id: x.id, revision: x.revision }).catch(() => {});
  await browser?.close();
  server?.kill();
  rmSync(tmp, { recursive: true, force: true });
  if (config) rmSync(config, { force: true });
});

const NOTHING = "表示の上限（秘密まで）を超えるため表示なし";

describe("表示の上限", () => {
  it("決めていなければ、今までどおりすべて出る", async () => {
    await toView(page, "#viewDashboard");
    await openBoard("記録");
    expect(await page.locator("#dashLimit").count()).toBe(0);
    await body("参考情報").locator("select[aria-label=機密区分]").waitFor();
    expect(await body("参考情報").locator("select[aria-label=機密区分] option").allTextContents()).toEqual(["社外秘", "秘密", "極秘"]);
    expect(await count("件数")).toBe(total);
    expect(await band()).toBe("極秘・営業情報・技術情報");
    await body("引き継ぎ").locator("textarea, button").first().waitFor();
    expect(await page.innerText(".dashGrid")).not.toContain("表示なし");
  });

  it("「設定…」で決める: 非表示になるデータを見せてから、反映", async () => {
    await page.click("#dashEdit");
    await page.click(".dashBar button:has-text('設定…')");
    await page.waitForSelector("select[aria-label=表示の上限]");
    expect(await page.$$eval("select[aria-label=表示の上限] option", (list) => list.map((x) => x.textContent))).toEqual(["なし", "社外秘まで", "秘密まで", "極秘まで"]);
    await page.selectOption("select[aria-label=表示の上限]", { label: "秘密まで" });
    const hidden = (await page.innerText(".capHidden")).replace(/\s+/g, " ");
    expect(hidden).toContain("この上限で非表示になるデータ");
    expect(hidden).toContain("表ごと");
    expect(hidden).toMatch(new RegExp(`読み込んだ ${total} 件のうち 2 件`));
    expect(hidden).toContain("「表示なし」になるパネル: イベント・引き継ぎ");
    expect(hidden).toContain("件数は編集者のみに表示");
    await page.click("[role=dialog] button:has-text('反映')");
    await page.waitForSelector("#dashLimit");
    await settled();
    expect(await page.innerText("#dashLimit")).toBe("秘密まで表示");
    expect(await count("件数")).toBe(total - 2);
    await page.click("#dashSave");
    await page.waitForFunction(() => !document.querySelector("#dashSave"), null, { timeout: 60_000 });
    const layout = await page.evaluate(() => (window as unknown as Win).__analysis.dash.item.value.layout);
    expect([layout.format, layout.cap]).toEqual(["mikage-dashboard-capped", { level: "2" }]);
  });

  it("開いた人には「秘密まで表示」だけ。集計・表・SPARQL は残ったものから、帯も残ったものの区分", async () => {
    await openBoard("記録");
    expect(await page.innerText("#dashLimit")).toBe("秘密まで表示");
    expect(await count("件数")).toBe(total - 2);
    const cells = async (id: string) => (await body(id).locator("tbody tr").allInnerTexts()).map((x) => x.split(/\s+/).filter(Boolean));
    expect((await cells("種別")).reduce((n, r) => n + Number(r.at(-1)), 0)).toBe(total - 2);
    expect((await cells("区分")).flat().filter((x) => x === "極秘" || x === "一覧にない区分")).toEqual([]);
    expect((await cells("三つ組")).at(0)?.at(-1)).toBe(String(total - 2));
    expect(await band()).toBe("秘密・営業情報・技術情報");
    expect(await body("イベント").innerText()).toContain(NOTHING);
    await body("引き継ぎ").locator("text=1 件ごとに除けない部品のため").waitFor();
    // 1 件ごとに除ける部品は、MIKAGE に上限を渡して使う（選べる区分も上限まで）
    await body("参考情報").locator("select[aria-label=機密区分]").waitFor();
    expect(await body("参考情報").locator("select[aria-label=機密区分] option").allTextContents()).toEqual(["社外秘", "秘密"]);
    // 何が除かれたか・何件かは言わない
    expect(await page.innerText("#app")).not.toMatch(/2 件を除|非表示になるデータ/);
    expect(await body("時計").innerText()).not.toContain("表示なし");
  });

  it("情報の種類で絞る（書いた種類だけ）", async () => {
    await page.click("#dashEdit");
    await page.click(".dashBar button:has-text('設定…')");
    await page.click(".capKinds label:has-text('技術情報')");
    await page.click("[role=dialog] button:has-text('反映')");
    await page.waitForFunction((n) => (window as unknown as Win).__analysis.dash.dataResults.value.記録?.rows === n, total - 3, { timeout: 60_000 });
    await settled();
    expect(await count("件数")).toBe(total - 3);
    expect(await page.getAttribute("#dashLimit", "title")).toContain("秘密まで（情報の種類は営業情報のみ）");
    expect(await band()).toBe("秘密・営業情報");
  });

  it("上限を外せば、元のとおり。SQL の画面はいつも同じ", async () => {
    await page.click(".dashBar button:has-text('設定…')");
    await page.selectOption("select[aria-label=表示の上限]", { label: "なし" });
    await page.click("[role=dialog] button:has-text('反映')");
    await page.waitForFunction(() => !document.querySelector("#dashLimit"));
    await settled();
    expect(await count("件数")).toBe(total);
    await toView(page, "#viewSql");
    await page.fill(".editor textarea", "SELECT COUNT(*) AS N FROM TBL_OBSERVATION");
    await page.click(".sqlBar button.primary");
    await page.waitForFunction((n) => document.querySelector(".resultTable tbody tr")?.textContent?.endsWith(String(n)), total, { timeout: 60_000 });
  });

  it("ページのエラーなし", () => { expect(errors).toEqual([]); });
});
