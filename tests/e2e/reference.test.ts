// SQL のリファレンス（2026-12-26、tsudo「Web ダッシュボードや SQL ページから使えるような、SQL 文のリファレンス文書を同梱できる？」）:
// 右の欄に書き方と例を出し、開いたまま SQL を書ける。F1 でカーソルの所の語、エラーの「修正方法」で当てはまる項目。例は入力欄へ入れられる。
// ダッシュボードの窓（モーダル）を開いている間も、欄の検索・スクロール・挿入が使える。本文の正しさは tests/unit/reference.test.ts。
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

type Win = { __analysis: { S: { cfg: unknown }; showView(v: string): void; sql: Record<string, { value: unknown }>; dash: { results: { value: Record<string, { state: string }> } } } };
const EDITOR = ".editor textarea";
const SEARCH = ".refPane input[type=search]";
const shown = () => page.getAttribute(".refItem", "data-id");
const lang = () => page.getAttribute(".refPane", "aria-label");
const caret = (selector: string, at: number) => page.locator(selector).evaluate((a: HTMLTextAreaElement, n) => { a.focus(); a.setSelectionRange(n, n); }, at);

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
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.evaluate(() => (window as unknown as Win).__analysis.showView("sql"));
  await page.waitForSelector(EDITOR);
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("SQL の画面", () => {
  it("「リファレンス」で開き、検索して、例を空の入力欄に入れる", async () => {
    await page.click(".sqlBar .refButton");
    await page.waitForSelector(".refPane");
    // すぐ打てる
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("リファレンスを検索");
    await page.keyboard.type("月ごと");
    await page.waitForSelector(".refRow[data-id=howto_month]");
    // ↓ で一覧へ、Enter で開く
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect.poll(shown).toBe("howto_month");
    await page.click(".refInsert >> nth=0");
    expect(await page.inputValue(EDITOR)).toMatch(/^SELECT STRFTIME\('%Y-%m', IMAGE_TIME\)/);
    // 画面の状態にも入り、そのまま実行できる
    await page.click(".sqlBar .primary");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value && (window as unknown as Win).__analysis.sql.result.value, null, { timeout: 60_000 });
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.sql.error.value)).toBeFalsy();
  });

  it("書きかけの SQL には、カーソルの所に部分だけ。置き換えは戻せる", async () => {
    await page.fill(EDITOR, "SELECT  FROM TBL_OBSERVATION");
    await caret(EDITOR, 7);
    await page.click(".refInsert >> nth=0");
    const text = await page.inputValue(EDITOR);
    expect(text).toMatch(/^SELECT STRFTIME\('%Y-%m', IMAGE_TIME\).* FROM TBL_OBSERVATION$/);
    // 打ったのと同じに戻る
    await page.keyboard.press("Control+z");
    expect(await page.inputValue(EDITOR)).toBe("SELECT  FROM TBL_OBSERVATION");
    await page.click(".refReplace >> nth=0");
    expect(await page.inputValue(EDITOR)).toMatch(/GROUP BY 1/);
    await page.click(".refUndo");
    expect(await page.inputValue(EDITOR)).toBe("SELECT  FROM TBL_OBSERVATION");
    await page.click(".refCopy >> nth=0");
    await page.waitForSelector(".refCopy:has-text('コピー済み')");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^SELECT STRFTIME/);
  });

  it("F1 でカーソルの所の語。入力欄のカーソルはそのまま", async () => {
    await page.fill(EDITOR, "SELECT COALESCE(ACTIVITY, '-') FROM TBL_OBSERVATION WHERE IN_AOI(SHAPE, '新宿')");
    await caret(EDITOR, 10);
    await page.keyboard.press("F1");
    await expect.poll(shown).toBe("coalesce");
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("SQL");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("F1");
    await expect.poll(shown).toBe("in_aoi");
  });

  it("エラーの「修正方法」で、当てはまる項目を開く", async () => {
    await page.fill(EDITOR, "SELECT NVL(ACTIVITY, '-') FROM TBL_OBSERVATION");
    await page.click(".sqlBar .primary");
    await page.click(".refFix", { timeout: 60_000 });
    expect(await page.textContent(".refItem h3")).toContain("NVL");
  });

  it("関連をたどって戻る。Esc は、一覧 → 検索を消す → 閉じる", async () => {
    await page.click(".refItem .refLink:not(.refResult *) >> nth=-1");
    const second = await shown();
    await page.click(".refBack");
    expect(await shown()).not.toBe(second);
    await page.fill(SEARCH, "割合");
    await page.waitForSelector(".refRow");
    await page.click(".refRow >> nth=0");
    await page.waitForSelector(".refItem");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".refRow");
    await page.keyboard.press("Escape");
    expect(await page.inputValue(SEARCH)).toBe("");
    await page.waitForSelector(".refChapter");
    await page.keyboard.press("Escape");
    await page.waitForSelector(".refPane", { state: "detached" });
  });

  it("関数の候補に 1 行の説明", async () => {
    await page.fill(EDITOR, "");
    await page.click(EDITOR);
    await page.keyboard.type("SELECT JULI");
    await page.waitForSelector(".sqlHints .hintAbout:has-text('通し番号')");
  });
});

describe("SPARQL", () => {
  const mode = (name: string) => page.click(`.sqlBar [role=radio]:has-text("${name}")`);

  it("入力の言語に合わせて本が替わる。手で選んだ本は、入力の言語を替えるまでそのまま", async () => {
    await page.click(".sqlBar .refButton");
    await page.waitForSelector(".refPane");
    expect(await lang()).toBe("SQL リファレンス");
    await mode("SPARQL");
    await expect.poll(lang).toBe("SPARQL リファレンス");
    await page.fill(EDITOR, "");
    await page.fill(SEARCH, "最新");
    await page.click(".refRow[data-id=howto_latest]");
    await page.click(".refInsert >> nth=0");
    expect(await page.inputValue(EDITOR)).toMatch(/^SELECT \?対象物名 /);
    // SQL の本にすると、SPARQL の欄には入れられない
    await page.click(".refLang [role=radio]:has-text('SQL')");
    await expect.poll(lang).toBe("SQL リファレンス");
    await page.fill(SEARCH, "count");
    await page.click(".refRow[data-id=count]");
    expect(await page.locator(".refInsert >> nth=0").isDisabled()).toBe(true);
    await page.waitForTimeout(600);
    expect(await lang()).toBe("SQL リファレンス");
  });

  it("F1 で SPARQL の語。書き間違いは、場所と理由と「修正方法」", async () => {
    await page.fill(EDITOR, "SELECT ?名前 WHERE { ?下 関係:上位+ ?上 }");
    await caret(EDITOR, "SELECT ?名前 WHERE { ?下 関係:上".length);
    await page.keyboard.press("F1");
    await expect.poll(shown).toBe("parent");
    expect(await lang()).toBe("SPARQL リファレンス");
    await page.fill(EDITOR, "SELECT ?地域 ?名前\nWHERE {\n  ?地域 a 種類:地域\n  ?地域 rdfs:label ?名前\n}");
    await page.click(".sqlBar .primary");
    await page.click(".refFix", { timeout: 60_000 });
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.sql.error.value)).toBe("SPARQL の書き方に誤り（4 行 3 文字目「?地域」）: この前に . か ; が必要");
    await expect.poll(shown).toBe("semicolon");
  });

  it("載せた例が、読み込んだ記録でそのまま動く", async () => {
    await page.fill(SEARCH, "種類・種別ごと");
    await page.click(".refRow[data-id=howto_count]");
    await page.click(".refInsert >> nth=0");
    await page.click(".sqlBar .primary");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value && !(window as unknown as Win).__analysis.sql.error.value && (window as unknown as Win).__analysis.sql.result.value, null, { timeout: 60_000 });
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.sql.result.value as { columns: string[] }).columns)).toEqual(["地域名", "件数"]);
  });

  it("関数の候補に 1 行の説明。SQL に戻すと SQL の本", async () => {
    await page.fill(EDITOR, "");
    await page.click(EDITOR);
    await page.keyboard.type("STRBEF");
    await page.waitForSelector(".sqlHints .hintAbout:has-text('より前')");
    await mode("SQL");
    await expect.poll(lang).toBe("SQL リファレンス");
    await page.fill(SEARCH, "");
    await page.click(".refPane [aria-label=リファレンスを閉じる]");
  });
});

describe("ダッシュボードの窓を開いたまま", () => {
  const QUERY = "[role=dialog] textarea[data-sql-field]";

  it("検索欄に打て、スクロールでき、例を窓の入力欄に入れられる", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.showView("dashboard"));
    await page.click("#dashTemplates");
    await page.click("[role=dialog] >> text=観測の件数 >> nth=0");
    await page.click("button:has-text('データ…')");
    await page.waitForSelector(QUERY);
    await page.click("[role=dialog] .refButton >> nth=0");
    await page.waitForSelector(".refPane");
    // 窓は、欄を除いた幅に収まる（動いて収まるので、待つ）
    const pane = (await page.locator(".refPane").boundingBox())!;
    await expect.poll(async () => { const win = (await page.locator("[role=dialog]").boundingBox())!; return win.x + win.width; }).toBeLessThanOrEqual(pane.x);
    await page.click(SEARCH);
    await page.keyboard.type("クロス集計");
    expect(await page.inputValue(SEARCH)).toBe("クロス集計");
    await page.fill(SEARCH, "");
    const scroll = () => page.locator(".refBody").evaluate((e) => e.scrollTop);
    await page.mouse.move(pane.x + 200, 500);
    await page.mouse.wheel(0, 300);
    await expect.poll(scroll).toBeGreaterThan(100);
    await page.fill(SEARCH, "重複");
    await page.click(".refRow >> nth=0");
    // 押した行は画面から消えるが、窓は開いたまま・カーソルは欄に残る
    await page.waitForSelector(".refItem");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".refPane")))).toBe(true);
    const before = await page.inputValue(QUERY);
    await page.click(".refItem .refInsert >> nth=0");
    expect(await page.inputValue(QUERY)).not.toBe(before);
    // 窓は開いたまま。入れたあとは窓の欄に続けて打てる
    expect(await page.evaluate(() => document.activeElement?.matches("[role=dialog] textarea"))).toBe(true);
    await page.keyboard.type(" ");
  });

  it("データの問いの言語を SPARQL にすると、SPARQL の本に替わる", async () => {
    await page.selectOption("[role=dialog] [aria-label=データの問いの言語] >> nth=0", "sparql");
    await expect.poll(lang).toBe("SPARQL リファレンス");
    await page.selectOption("[role=dialog] [aria-label=データの問いの言語] >> nth=0", "sql");
    await expect.poll(lang).toBe("SQL リファレンス");
  });

  it("欄の Esc では窓を閉じず、窓の Esc では窓だけ閉じる", async () => {
    await page.click(SEARCH);
    await page.keyboard.press("Escape");
    expect(await page.locator(QUERY).count()).toBeGreaterThan(0);
    expect(await page.locator(".refPane").count()).toBe(1);
    await page.focus(QUERY);
    await page.keyboard.press("F1");
    await page.waitForSelector(".refPane");
    await page.keyboard.press("Escape");
    await page.waitForSelector(QUERY, { state: "detached" });
    expect(await page.locator(".refPane").count()).toBe(1);
  });

  it("画面のエラーなし", () => {
    expect(errors).toEqual([]);
  });
});
