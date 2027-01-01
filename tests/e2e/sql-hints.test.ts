// SQL の入力の候補の一覧（2027-01-01、tsudo「vscodeみたいに、次の候補がもう少し選びやすいといいね」「SQLを解釈して、SQL内の変数もサジェストできるとぐっどだな」）:
// 打った所に次に書ける物が並び、↑↓ と Tab・Enter で入る。その SQL の中で付けた名前（WITH・別名・AS・:名前、SPARQL の ?変数）も出す。
// 窓の中では、Esc は一覧だけを閉じる。候補の並び・SQL の読み方は tests/unit/sql-hints.test.ts。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];

type Win = { __analysis: { S: { cfg: unknown }; showView(v: string): void; sql: Record<string, { value: unknown }> & { run(): Promise<void> }; dash: { results: { value: Record<string, { state: string }> } } } };
const EDITOR = ".editor textarea";
const LIST = ".sqlHints";
/** 一覧に出ている候補（入れる文字）。 */
const items = () => page.locator(`${LIST} li .font-mono`).allInnerTexts();
const gone = () => page.waitForSelector(LIST, { state: "detached" });
/** 欄を空にして打つ。 */
async function write(selector: string, text: string): Promise<void> {
  await page.fill(selector, "");
  await page.click(selector);
  await page.keyboard.type(text);
}

beforeAll(async () => {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.evaluate(() => (window as unknown as Win).__analysis.showView("sql"));
  // はじめて使う欄で、一覧の部品を読む（読み終わる前に打った字には出ないので、出るまで Ctrl+Space）
  await page.click(EDITOR);
  for (let i = 0; i < 100 && !(await page.locator(LIST).count()); i++) {
    await page.keyboard.press("Control+Space");
    await page.waitForTimeout(50);
  }
  await page.keyboard.press("Escape");
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("SQL の画面", () => {
  it("WITH の表と列・AS の名前が出て、↓ と Tab で入る。Ctrl+Z で戻る", async () => {
    await write(EDITOR, "WITH 船 AS (SELECT OBJECT_NAME AS 名前, COUNT(*) AS 回数 FROM TBL_OBSERVATION GROUP BY 1) SELECT * FROM ");
    await expect.poll(async () => (await items())[0]).toBe("船");
    await page.keyboard.press("Tab");
    await page.keyboard.type(" ORDER BY ");
    await expect.poll(async () => (await items()).slice(0, 2)).toEqual(["名前", "回数"]);
    await page.keyboard.press("ArrowDown");
    expect(await page.textContent(`${LIST} .hintAbout`)).toContain("回数 = COUNT(*)");
    await page.keyboard.press("Tab");
    await gone();
    const done = await page.inputValue(EDITOR);
    expect(done).toMatch(/SELECT \* FROM 船 ORDER BY 回数$/);
    await page.keyboard.press("Control+z");
    expect(await page.inputValue(EDITOR)).toBe(done.slice(0, -2));
  });

  it("結合は ON まで入り、別名. のあとはその表の列", async () => {
    await write(EDITOR, "SELECT * FROM TBL_OBSERVATION AS o JOIN TBL_TAX");
    await expect.poll(async () => (await items())[0]).toMatch(/^TBL_TAXONOMY AS (\w+) ON \1\.CLASS_ID = o\.CLASS_ID$/);
    await page.keyboard.press("Enter");
    await page.keyboard.type(" WHERE o.ACT");
    await expect.poll(items).toEqual(["ACTIVITY"]);
  });

  it("名前を打ち終えた Enter は改行。Esc で閉じ、Ctrl+Space で出す。貼り付けでは出ない", async () => {
    await write(EDITOR, "SELECT * FROM TBL_OBSERVATION");
    await expect.poll(async () => (await items()).length).toBeGreaterThan(0);
    await page.keyboard.press("Enter");
    expect(await page.inputValue(EDITOR)).toBe("SELECT * FROM TBL_OBSERVATION\n");
    await page.keyboard.type("WH");
    await expect.poll(async () => (await items())[0]).toBe("WHERE");
    await page.keyboard.press("Escape");
    await gone();
    await page.keyboard.press("Control+Space");
    await page.keyboard.press("Enter");
    // 句のあとは、続けて次の候補
    await expect.poll(async () => (await items()).length).toBeGreaterThan(5);
    expect(await page.inputValue(EDITOR)).toBe("SELECT * FROM TBL_OBSERVATION\nWHERE ");
    await page.evaluate(() => document.execCommand("insertText", false, "KIND IS NOT NULL"));
    await gone();
  });

  it("値は、読み込み済みの行から。:名前 は、その SQL で使ったもの", async () => {
    const answer = await page.evaluate(async () => {
      const { sql } = (window as unknown as Win).__analysis;
      sql.sql.value = "SELECT KIND, COUNT(*) AS N FROM TBL_OBSERVATION WHERE KIND <> '' GROUP BY 1 ORDER BY 2 DESC, 1";
      await sql.run();
      return (sql.result.value as { rows: string[][] }).rows.map((r) => r[0]);
    });
    expect(answer.length).toBeGreaterThan(0);
    await write(EDITOR, "SELECT * FROM TBL_OBSERVATION WHERE KIND = '");
    await expect.poll(async () => (await items()).sort()).toEqual(answer.map((v) => `'${v}'`).sort());
    await page.click(`${LIST} li >> nth=0`);
    expect(await page.inputValue(EDITOR)).toMatch(/WHERE KIND = '[^']+'$/);
    await write(EDITOR, "SELECT * FROM TBL_OBSERVATION WHERE IMAGE_TIME >= :開始日 AND CREATED_AT >= :");
    await expect.poll(items).toEqual([":開始日"]);
  });

  it("SPARQL は、その問いの ?変数", async () => {
    await page.click('.sqlBar [role=radio]:has-text("SPARQL")');
    await write(EDITOR, "SELECT ?地域 WHERE { ?地域 a 種類:地域 ; rdfs:label ?名前 . ?");
    await expect.poll(items).toEqual(["?地域", "?名前"]);
    expect(await page.textContent(`${LIST} .hintAbout`)).toContain("種類:地域");
    await page.keyboard.press("Escape");
    await page.click('.sqlBar [role=radio]:has-text("SQL") >> nth=0');
  });
});

describe("ダッシュボードの窓", () => {
  const settled = () => page.waitForFunction(() => {
    const all = Object.values((window as unknown as Win).__analysis.dash.results.value);
    return all.length > 0 && all.every((r) => r.state !== "running");
  }, null, { timeout: 60_000 });

  it("データの問い: 一覧は窓の上に出て、Esc は一覧だけを閉じる", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.showView("dashboard"));
    await page.click("#dashTemplates");
    await page.click("[role=dialog] >> text=観測の件数 >> nth=0");
    await settled();
    await page.click("button:has-text('データ…')");
    const query = "[role=dialog] textarea[data-sql-field]";
    await page.click(query);
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" AND KIN");
    await expect.poll(async () => (await items())[0]).toBe("KIND");
    await page.click(`${LIST} li >> nth=0`);
    expect(await page.inputValue(query)).toMatch(/ AND KIND$/);
    await page.keyboard.type(" ");
    await page.waitForSelector(LIST);
    await page.keyboard.press("Escape");
    await gone();
    expect(await page.locator(query).count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.waitForSelector(query, { state: "detached" });
  });

  it("指標の式: データの列", async () => {
    await page.click("#dashMore");
    await page.click("#dashMetrics");
    await page.click("[role=dialog] button:has-text('指標を追加')");
    const expr = "[role=dialog] textarea[aria-label=指標の式]";
    await write(expr, "COUNT(DISTINCT OBJECT_N");
    await expect.poll(async () => (await items())[0]).toBe("OBJECT_NAME");
    await page.keyboard.press("Tab");
    expect(await page.inputValue(expr)).toBe("COUNT(DISTINCT OBJECT_NAME");
    await write(expr, "SUM(CASE WHEN KIND = '");
    await expect.poll(async () => (await items()).length).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  });

  it("画面のエラーなし", () => {
    expect(errors).toEqual([]);
  });
});
