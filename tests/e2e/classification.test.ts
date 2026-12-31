// 機密区分（MIKAGE 全体の 3 段目。2026-12-23 tsudo「ミカゲ全体で導入検討して」「1件ごとにも付ける」）: 帯（6 つの画面・全画面）・
// ダッシュボードの印とその理由・作成者は上げるだけ・保存したものの印（ファイル名・図の中・PowerPoint・報告書）・MIKAGE の監査ログ。
// 情報の種類（2026-12-24 tsudo「秘密の営業情報と、秘密の技術情報があったら、画面としては秘密、営業情報、技術情報にしたい」）・外部のカタログの
// 対比表・衛星ごとの区分も。設定ファイルに classification を足した MIKAGE のページで確かめる（足さないときは何も出ない: ほかの e2e のファイル名のまま）。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const HEAD = "区分の試し";
/** TBL_OBSERVATION は機密性2 の営業情報、書いていない表（TBL_EVENT など）は機密性1、国の表は公開（印なし）。表には符号で入れる。 */
const SETTINGS = {
  levels: [
    { code: "0", name: "公開", en: "Public" }, { code: "1", name: "機密性1", en: "Level 1", mark: "【機1】", color: "#1d4ed8" },
    { code: "2", name: "機密性2", en: "Level 2", mark: "【機2】", color: "#c2410c", note: "複製・転送は許可制" },
    { code: "3", name: "機密性3", en: "Level 3", mark: "【機3】", color: "#991b1b", note: "取扱者限り" },
  ],
  categories: [{ code: "B", name: "営業情報", en: "Business", mark: "営業" }, { code: "T", name: "技術情報", en: "Technical", mark: "技術" }, { code: "P", name: "特許", en: "Patent" }],
  default: "機密性1",
  tables: { TBL_OBSERVATION: { level: "機密性2", categories: ["営業情報"] }, TBL_OBSERVATION_AREA: "機密性2", TBL_COUNTRY: "公開" },
};

/** 外部のカタログの対比表（NOTE の値 → 中のレベルと情報の種類）。 */
const RULES = { rules: [{ match: "OPEN", level: "公開" }, { match: "SECRET*", level: "機密性3" }, { match: "*TEC*", categories: ["技術情報"] }] };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Win = { __analysis: Record<string, Any> };
interface Line { kind: string; action: string; target?: string; count?: number; detail: { page: string; level?: string; tables: string[]; bytes?: number; chars?: number; sha256: string } }

const tmp = mkdtempSync(join(tmpdir(), "mikage-level-"));
const errors: string[] = [];
let config = "";
let server: ChildProcess;
let browser: Browser;
let page: Page;

function start(): Promise<string> {
  // 模擬サーバーの設定ファイルと同じフォルダに置く（中の相対のパスが合うように）
  const base = inject("config");
  config = join(dirname(base), "config.level.jsonc");
  // 画像カタログの区分の列は、設定ファイルに書いたものだけ読む（模擬の列 NOTE を、値の言い方の違う外部のカタログの区分の列に見立てて、対比表で振り分ける）
  writeFileSync(config, readFileSync(base, "utf-8").replace("{", `{\n  "classification": ${JSON.stringify(SETTINGS)},`).replace('"azimuth": "SAT_AZIMUTH",', '"azimuth": "SAT_AZIMUTH", "securityLevel": "NOTE",')
    .replace(/("imageCatalogs":\s*\[\s*\{)/, `$1 "securityLevel": ${JSON.stringify(RULES)},`)
    .replace(/("satelliteCatalogs":\s*\[\s*\{[^]*?"fields":\s*\{)/, '$1 "securityLevel": "SECURITY_LEVEL", "securityCategory": "SECURITY_CATEGORY",'));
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

/** 帯の文字（出ていなければ null）。 */
const band = () => page.evaluate(() => { const x = document.querySelector<HTMLElement>("#app > .levelBand"); return x ? { name: x.dataset.level, text: x.innerText.replace(/\s+/g, " ").trim(), top: x.getBoundingClientRect().top } : null; });
/** 監査ログの保存・コピーの行（書き終わるまで待つ）。ダッシュボードを開いた行（open・web-dashboard）は数えない。 */
async function lines(action: string, least = 1): Promise<Line[]> {
  for (let i = 0; ; i++) {
    let got: Line[] = [];
    try {
      const files = readdirSync(join(tmp, "audit"), { recursive: true }).map(String).filter((f) => f.endsWith(".jsonl"));
      got = files.flatMap((f) => readFileSync(join(tmp, "audit", f), "utf-8").trim().split("\n").map((x) => JSON.parse(x) as Line)).filter((x) => x.action === action && x.kind !== "open");
    } catch { /* まだフォルダがない */ }
    if (got.length >= least) return got;
    if (i > 50) throw new Error(`監査ログに ${action} が ${least} 行ない（${got.length} 行）`);
    await new Promise((r) => setTimeout(r, 200));
  }
}
async function save(click: () => Promise<unknown>): Promise<{ name: string; bytes: Buffer }> {
  const [d] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), click()]);
  return { name: d.suggestedFilename(), bytes: readFileSync((await d.path())!) };
}
async function run(sql: string): Promise<void> {
  await toView(page, "#viewSql");
  await page.fill(".editor textarea", sql);
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
  expect(await page.evaluate(() => (window as unknown as Win).__analysis.sql.error.value)).toBe("");
}
/** PowerPoint の 1 枚ごとの文字。 */
async function slides(bytes: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  return Promise.all(names.map(async (n) => (await zip.file(n)!.async("string")).replace(/<[^>]+>/g, " ")));
}
const board = (title: string, layout: object) => ({ title: `${HEAD} ${title}`, shared: true, layout: { format: "mikage-dashboard", version: 1, ...layout } });
const data = (name: string, text: string) => ({ data: [{ name, lang: "sql", text, key: "" }], panels: [{ id: "a", kind: "table", title: "一覧", x: 0, y: 0, w: 12, h: 4, lang: "sql", data: name, text: `SELECT * FROM ${name}` }] });
async function openBoard(title: string): Promise<void> {
  await page.click(`.dashItem:has-text("${HEAD} ${title}")`);
  await page.waitForFunction((t) => document.querySelector("#dashTitle")?.textContent === t, `${HEAD} ${title}`);
}

beforeAll(async () => {
  browser = await chromium.launch({ env: { ...process.env, LANG: "C.UTF-8" } });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(await start());
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await ask("save", board("イベント", data("イベント", "SELECT EVENT_ID, EVENT_NAME FROM TBL_EVENT")));
  await ask("save", board("記録", data("記録", "SELECT OBS_ID, KIND, IMAGE_TIME FROM TBL_OBSERVATION")));
  await ask("save", board("国", data("国", "SELECT * FROM TBL_COUNTRY")));
  await ask("save", board("衛星", { data: [], panels: [{ id: "s", kind: "view", title: "衛星パス", x: 0, y: 0, w: 12, h: 8, lang: "sql", text: "", view: { part: "sat_pass" } }] }));
  await ask("save", board("入力", { ...data("記録", "SELECT OBS_ID, KIND FROM TBL_OBSERVATION"), panels: [{ id: "r", kind: "input", title: "参考情報", x: 0, y: 0, w: 6, h: 8, lang: "sql", data: "記録", text: "SELECT * FROM 記録", input: { part: "reference" } }] }));
});
afterAll(async () => {
  const v = await ask<{ items: { id: string; title: string; revision: number; mine: boolean }[] }>("list").catch(() => ({ items: [] }));
  for (const x of v.items) if (x.mine && x.title.startsWith(HEAD)) await ask("delete", { id: x.id, revision: x.revision }).catch(() => {});
  await browser?.close();
  server?.kill();
  rmSync(tmp, { recursive: true, force: true });
  if (config) rmSync(config, { force: true });
});

describe("機密区分", () => {
  it("帯: どの表も開ける画面は、設定にある区分のうちいちばん高いレベルに、情報の種類をすべて。画面の一番上に", async () => {
    for (const id of ["#viewGraph", "#viewSql", "#viewFeed", "#viewDashboard"] as const) {
      await toView(page, id);
      expect(await band(), id).toEqual({ name: "機密性2・営業情報", text: "機密性2 営業情報 複製・転送は許可制", top: 0 });
    }
  });

  it("SQL の結果: ファイル名の頭に、読んだ表の区分の印。図の中と PowerPoint にも。監査ログには中身を書かない", async () => {
    await run("SELECT EVENT_NAME, STATUS FROM TBL_EVENT");
    const csv = await save(() => page.click(".results button:has-text('CSV で保存')"));
    expect(csv.name).toMatch(/^【機1】結果_\d{8}_\d{4}\.csv$/);
    const [line] = await lines("web-sql");
    expect(line).toMatchObject({ kind: "export", target: csv.name, detail: { page: "統合データ分析", level: "機密性1", tables: ["TBL_EVENT"], bytes: csv.bytes.length } });
    expect(line.detail.sha256).toBe(createHash("sha256").update(csv.bytes).digest("hex"));
    expect(line.count).toBe(csv.bytes.toString("utf-8").trim().split("\n").length - 1);
    // 観測記録とつなげば、高いほう
    await run("SELECT o.KIND AS 種別, COUNT(*) AS 件数 FROM TBL_OBSERVATION o LEFT JOIN TBL_EVENT e ON e.EVENT_ID = o.IMAGE_ID GROUP BY 1");
    await page.click(".results button:has-text('コピー')");
    const copied = (await lines("web-sql", 2))[1];
    expect(copied).toMatchObject({ kind: "copy", detail: { level: "機密性2・営業情報", tables: ["TBL_OBSERVATION", "TBL_EVENT"] } });
    expect(copied.detail.chars).toBe((await page.evaluate(() => navigator.clipboard.readText())).length);
    await page.click(".results [role=radio]:has-text('グラフ')");
    const png = await save(() => page.click(".results button:has-text('PNG で保存')"));
    expect(png.name).toMatch(/^【機2・営業】.*\.png$/);
    const deck = await save(() => page.click(".results button:has-text('PowerPoint で保存')"));
    expect(deck.name).toMatch(/^【機2・営業】.*\.pptx$/);
    const [text] = await slides(deck.bytes);
    expect(text).toContain("機密性2・営業情報（複製・転送は許可制）");
    // 印のない区分（公開）: ファイル名はそのまま、監査ログには区分も残る
    await run("SELECT * FROM TBL_COUNTRY");
    await page.click(".results [role=radio]:has-text('表')");
    expect((await save(() => page.click(".results button:has-text('CSV で保存')"))).name).toMatch(/^結果_/);
    expect((await lines("web-sql", 5))[4].detail).toMatchObject({ level: "公開", tables: ["TBL_COUNTRY"] });
  });

  it("ダッシュボード: 帯と印は、使う表の区分。印を押すと、どの表でそうなったか。一覧にも印", async () => {
    await toView(page, "#viewDashboard");
    await page.click("[role=tab]:has-text('自分')");
    await page.waitForFunction((h) => [...document.querySelectorAll(".dashItem")].filter((x) => x.textContent!.includes(h) && x.querySelector(".levelMark")).length === 4, HEAD, { timeout: 60_000 });
    const marks = await page.$$eval(".dashItem", (list, h) => Object.fromEntries(list.filter((x) => x.textContent!.includes(h)).map((x) => [x.querySelector("span")!.textContent!.replace(`${h} `, ""), x.querySelector(".levelMark")?.textContent ?? ""])), HEAD);
    expect(marks).toEqual({ イベント: "機密性1", 記録: "機密性2・営業情報", 国: "", 入力: "機密性2・営業情報", 衛星: "機密性1" });
    await openBoard("国");
    expect(await band()).toBeNull();
    expect(await page.locator("#dashLevel").count()).toBe(0);
    await page.click("button[aria-label=一覧に戻る]");
    await openBoard("記録");
    expect((await band())?.name).toBe("機密性2・営業情報");
    await page.click("#dashLevel");
    const why = (await page.innerText(".levelWhy")).replace(/\s+/g, " ");
    expect(why).toContain("機密性2・営業情報（複製・転送は許可制）");
    expect(why).toContain("機密性2・営業情報 観測記録");
    await page.keyboard.press("Escape");
    await page.click("button[aria-label=一覧に戻る]");
  });

  it("作成者は使う表の区分より上げる・情報の種類を足すだけ。上げた区分は帯・印・保存したものに付く", async () => {
    await openBoard("イベント");
    expect((await band())?.name).toBe("機密性1");
    await page.click("#dashEdit");
    await page.click(".dashBar button:has-text('設定…')");
    await page.waitForSelector("select[aria-label=機密区分]");
    expect(await page.$$eval("select[aria-label=機密区分] option", (list) => list.map((x) => x.textContent))).toEqual(["使用する表に従う（機密性1）", "機密性2", "機密性3"]);
    // 情報の種類だけを足す（レベルは使用する表に従う）
    await page.click("[role=dialog] label:has-text('特許')");
    await page.click("[role=dialog] button:has-text('反映')");
    expect(await band()).toEqual({ name: "機密性1・特許", text: "機密性1 特許", top: 0 });
    await page.click(".dashBar button:has-text('設定…')");
    await page.selectOption("select[aria-label=機密区分]", "機密性3");
    await page.click("[role=dialog] label:has-text('技術情報')");
    await page.click("[role=dialog] label:has-text('特許')");
    await page.click("[role=dialog] button:has-text('反映')");
    expect(await band()).toEqual({ name: "機密性3・技術情報", text: "機密性3 技術情報 取扱者限り", top: 0 });
    await page.click("#dashSave");
    await page.waitForFunction(() => !document.querySelector("#dashSave"), null, { timeout: 60_000 });
    await page.click("#dashLevel");
    expect(await page.innerText(".levelWhy")).toContain("作成者が「機密性3・技術情報」に設定");
    await page.keyboard.press("Escape");
    await page.click("#dashExport");
    const deck = await save(() => page.click("[role=menuitem]:has-text('PowerPoint')"));
    expect(deck.name).toMatch(/^【機3・技術】区分の試し イベント_.*\.pptx$/);
    const all = await slides(deck.bytes);
    expect(all.length).toBe(2);
    for (const x of all) expect(x).toContain("機密性3・技術情報（取扱者限り）");
    await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#dashExport")!.disabled);
    await page.click("#dashExport");
    expect((await save(() => page.click("[role=menuitem]:has-text('PNG')"))).name).toMatch(/^【機3・技術】.*\.png$/);
    expect((await lines("web-dashboard", 2)).map((x) => x.detail.level)).toEqual(["機密性3・技術情報", "機密性3・技術情報"]);
  });

  it("全画面でも、いちばん上に帯", async () => {
    await page.click(".dashBar button[aria-label=全画面]");
    await page.waitForFunction(() => document.fullscreenElement?.querySelector(".levelBand"));
    expect(await page.evaluate(() => { const x = document.fullscreenElement!.querySelector<HTMLElement>(".levelBand")!; return [x.dataset.level, x === document.fullscreenElement!.querySelector(":scope > *")]; })).toEqual(["機密性3・技術情報", true]);
    await page.evaluate(() => document.exitFullscreen());
    await page.waitForFunction(() => !document.fullscreenElement);
  });

  it("観測記録の報告書: 印刷では各ページの上に出る形で、区分と取扱い", async () => {
    await page.click("#dashExport");
    await page.click("#dashReport");
    await page.waitForSelector(".reportCount", { timeout: 60_000 });
    await page.fill("#reportFrom", "2000-01-01");
    await page.fill("#reportTo", "2100-12-31");
    await page.selectOption("#reportMap", "");
    const file = await save(() => page.click("#reportSave"));
    expect(file.name).toMatch(/^【機2・営業】.*\.html$/);
    expect(file.bytes.toString("utf-8")).toContain('<table class="paged"><thead><tr><td><div class="level"><b style="background:#c2410c;color:#ffffff">機密性2・営業情報</b> 複製・転送は許可制</div>');
    expect((await lines("web-report"))[0].detail).toMatchObject({ level: "機密性2・営業情報", tables: ["TBL_OBSERVATION", "TBL_OBSERVATION_AREA", "TBL_IMAGE_CATALOG"] });
    await page.keyboard.press("Escape");
  });

  it("1 件ごとの区分: 問いに書かなくても読み、読んだ行の区分まで上がる。画像は連携元の値のまま（外部の言い方は対比表で）", async () => {
    /** OBJECTID 1 の値を変える（前の値を返す: 模擬サーバーはほかのテストも使うので、終わったら戻す）。 */
    const put = async (table: string, column: string, value: string | null): Promise<string | null> => {
      const url = await page.evaluate((t) => ((window as unknown as Win).__analysis.sql.tables.value as { name: string; url: string }[]).find((x) => x.name === t)!.url, table);
      const ask = async (path: string, form: Record<string, string>) => (await fetch(`${url}/${path}`, { method: "POST", body: new URLSearchParams({ f: "json", ...form }) })).json();
      const was = await ask("query", { where: "OBJECTID = 1", outFields: column, returnGeometry: "false" }) as { features: { attributes: Record<string, string | null> }[] };
      const did = await ask("applyEdits", { updates: JSON.stringify([{ attributes: { OBJECTID: 1, [column]: value } }]) }) as { updateResults: { success: boolean }[] };
      expect(did.updateResults[0].success).toBe(true);
      return was.features[0].attributes[column];
    };
    const csv = async (sql: string) => {
      await run(sql);
      await page.click(".results [role=radio]:has-text('表')");
      return (await save(() => page.click(".results button:has-text('CSV で保存')"))).name;
    };
    const count = "SELECT KIND, COUNT(*) AS N FROM TBL_OBSERVATION GROUP BY 1";
    const image = "SELECT IMG_ID FROM TBL_IMAGE_CATALOG WHERE OBJECTID = 1";
    const obs = await put("TBL_OBSERVATION", "SECURITY_LEVEL", "3");
    const kind = await put("TBL_OBSERVATION", "SECURITY_CATEGORY", "T");
    const satellite = await put("TBL_SATELLITE", "SECURITY_CATEGORY", "P");
    const note = await put("TBL_IMAGE_CATALOG", "NOTE", "open");
    try {
      await toView(page, "#viewSql");
      await page.click(".sqlBar button:has-text('最新を取得')");
      expect(await csv(count)).toMatch(/^【機3・営業・技術】/);
      expect((await band())?.name).toBe("機密性3・営業情報・技術情報");
      // 列の符号は、名前にして出す。条件も名前で。英語は LEVEL_NAME
      await run("SELECT SECURITY_LEVEL AS 区分, LEVEL_NAME(SECURITY_LEVEL, 'en') AS EN FROM TBL_OBSERVATION WHERE SECURITY_LEVEL = '機密性3'");
      expect(await page.locator(".resultTable tbody tr").first().locator("td").allTextContents()).toEqual(["1", "機密性3", "Level 3"]);
      await run("SELECT SECURITY_CATEGORY AS 種類, CATEGORY_NAME(SECURITY_CATEGORY, 'en') AS EN FROM TBL_OBSERVATION WHERE HAS_CATEGORY(SECURITY_CATEGORY, '技術情報')");
      expect(await page.locator(".resultTable tbody tr").first().locator("td").allTextContents()).toEqual(["1", "技術情報", "Technical"]);
      // 表の区分（機密性1）より低い値も、画像はそのまま
      expect(await csv(image)).toMatch(/^結果_/);
      expect((await band())?.name).toBe("機密性2・営業情報");
      // カタログの値「SECRET/TECH」は、設定ファイルの対比表で機密性3 の技術情報（SECURITY_LEVEL・SECURITY_CATEGORY の列に）。元の列はそのまま
      await put("TBL_IMAGE_CATALOG", "NOTE", "SECRET/TECH");
      await page.click(".sqlBar button:has-text('最新を取得')");
      expect(await csv(image)).toMatch(/^【機3・技術】/);
      await run("SELECT NOTE, SECURITY_LEVEL, SECURITY_CATEGORY FROM TBL_IMAGE_CATALOG WHERE OBJECTID = 1");
      expect(await page.locator(".resultTable tbody tr").first().locator("td").allTextContents()).toEqual(["1", "SECRET/TECH", "機密性3", "技術情報"]);
      await toView(page, "#viewDashboard");
      await page.click("button[aria-label=一覧に戻る]");
      await openBoard("記録");
      await page.waitForFunction(() => document.querySelector<HTMLElement>("#app > .levelBand")?.dataset.level === "機密性3・営業情報・技術情報");
      // 衛星ごとの区分: 衛星を中で使う部品のあるダッシュボードだけ
      await page.click("button[aria-label=一覧に戻る]");
      await openBoard("衛星");
      await page.waitForFunction(() => document.querySelector<HTMLElement>("#app > .levelBand")?.dataset.level === "機密性1・特許");
      await toView(page, "#viewGraph");
      await page.click("#modeAll");
      await page.selectOption("#period", "0");
      await page.click("#btnLoadAll");
      await page.waitForFunction(() => document.querySelector<HTMLElement>("#app > .levelBand")?.dataset.level?.startsWith("機密性3・営業情報・技術情報"));
    } finally {
      await put("TBL_OBSERVATION", "SECURITY_LEVEL", obs);
      await put("TBL_OBSERVATION", "SECURITY_CATEGORY", kind);
      await put("TBL_SATELLITE", "SECURITY_CATEGORY", satellite);
      await put("TBL_IMAGE_CATALOG", "NOTE", note);
    }
  });

  it("参考情報の入力: 表の区分から上の区分と、情報の種類を選んで保存", async () => {
    await toView(page, "#viewDashboard");
    if (await page.locator("button[aria-label=一覧に戻る]").count()) await page.click("button[aria-label=一覧に戻る]");
    await openBoard("入力");
    const part = page.locator(".referenceForm");
    await part.locator("select[aria-label=機密区分]").waitFor();
    expect(await part.locator("select[aria-label=機密区分] option").allTextContents()).toEqual(["機密性1", "機密性2", "機密性3"]);
    await part.locator("input[aria-label=題名]").fill(`${HEAD} 参考情報`);
    await part.locator("select[aria-label=機密区分]").selectOption("機密性3");
    await part.locator("label:has-text('営業情報')").click();
    await part.locator("label:has-text('特許')").click();
    await part.locator("button:has-text('保存')").click();
    await part.locator("text=参考情報を直す").waitFor();
    expect(await part.locator("select[aria-label=機密区分]").inputValue()).toBe("機密性3");
    expect(await part.locator("label.check:has([data-state=checked])").allTextContents()).toEqual(expect.arrayContaining(["営業情報", "特許"]));
    const url = await page.evaluate(() => ((window as unknown as Win).__analysis.sql.tables.value as { name: string; url: string }[]).find((x) => x.name === "TBL_REFERENCE_INFO")!.url);
    const got = await (await fetch(`${url}/query`, { method: "POST", body: new URLSearchParams({ f: "json", where: `TITLE = '${HEAD} 参考情報'`, outFields: "SECURITY_LEVEL,SECURITY_CATEGORY" }) })).json() as { features: { attributes: object }[] };
    expect(got.features.map((x) => x.attributes)).toEqual([expect.objectContaining({ SECURITY_LEVEL: "3", SECURITY_CATEGORY: "B,P" })]);
    await part.locator("button:has-text('削除')").click();
    await page.click("dialog.modal button:has-text('削除')");
    await part.locator("text=新しい参考情報").waitFor();
  });

  it("ページのエラーなし", () => { expect(errors).toEqual([]); });
});
