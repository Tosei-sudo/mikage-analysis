// 入力の部品で対象を続けて選び直したとき（2026-12-21 の実機テスト）: 先に選んだ対象の答えが遅れて届いても、今の対象の内容だけを出す。
// 打ちかけの備考・個体は別の記録へ持ち越さない。通報で直した行は、ほかの部品が書いたあとの読み直しでも残る。
// 書くのは判読済みの 1 件だけ（最後に戻す）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
/** 待たせる頼み（部品/住所 → 体を見て ms）と、答えを返し終えた頼み。 */
let slow: Record<string, (body: string) => number> = {};
const answered: string[] = [];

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

type Win = { __analysis: { S: { cfg: unknown } } };

async function addInput(part: string): Promise<Locator> {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${part}`);
  const box = page.locator(`section[data-kind=input]:has([data-part=${part}])`);
  await box.waitFor({ timeout: 60_000 });
  return box;
}

/** 対象を A（答えが遅い）→ B（速い）と続けて選び、A の答えが届くまで待つ。B の ID を返す。 */
async function twoInARow(box: Locator, word: string, call: string): Promise<{ a: string; b: string }> {
  const pick = box.locator(`select[aria-label=対象の${word}]`);
  await pick.locator("option").nth(2).waitFor({ state: "attached", timeout: 60_000 });
  const a = (await pick.locator("option").nth(1).getAttribute("value"))!;
  const b = (await pick.locator("option").nth(2).getAttribute("value"))!;
  slow = { [call]: (body) => (body.includes(a) ? 1500 : 0) };
  answered.length = 0;
  await pick.selectOption(a);
  await expect.poll(() => started.includes(call), { timeout: 10_000 }).toBe(true);
  await pick.selectOption(b);
  await expect.poll(() => answered.filter((x) => x === call).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
  await page.waitForTimeout(200);
  slow = {};
  started.length = 0;
  return { a, b };
}
const started: string[] = [];

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.route(/\/mikage\/input\//, async (route) => {
    const call = route.request().url().split("/mikage/input/")[1];
    started.push(call);
    const ms = slow[call]?.(route.request().postData() ?? "") ?? 0;
    if (ms) await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });
  page.on("requestfinished", (r) => {
    const m = /\/mikage\/input\/(.+)$/.exec(r.url());
    if (m) answered.push(m[1]);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.click("#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("入力の部品: 対象を続けて選び直す", () => {
  it("画像の評価: 前の画像の答えが遅れて届いても、今の画像の行を出したまま", async () => {
    const box = await addInput("review");
    await twoInARow(box, "画像", "review/form");
    await box.locator(".reviewRow[data-key='']").waitFor({ timeout: 10_000 });
    expect(await box.locator("svg.animate-spin").count()).toBe(0);
  });

  it("画像の評価: 書きかけは別の画像を選んでも残り、戻ると出る。取消で消える", async () => {
    const box = page.locator("section[data-kind=input]:has([data-part=review])");
    const pick = box.locator("select[aria-label=対象の画像]");
    const a = (await pick.locator("option").nth(1).getAttribute("value"))!;
    const b = (await pick.locator("option").nth(2).getAttribute("value"))!;
    const whole = box.locator(".reviewRow[data-key='']");
    const note = whole.locator("input[aria-label$=のメモ]");
    await pick.selectOption(a);
    await expect.poll(() => note.inputValue().catch(() => "?"), { timeout: 10_000 }).toBe("");
    await note.fill("書きかけのメモ");
    await pick.selectOption(b);
    await box.getByText("ほかに書きかけの画像 1 件").waitFor({ timeout: 10_000 });
    expect(await note.inputValue()).toBe("");
    await pick.selectOption(a);
    await expect.poll(() => note.inputValue().catch(() => "?"), { timeout: 10_000 }).toBe("書きかけのメモ");
    await box.locator(".undoReview").click();
    expect(await note.inputValue()).toBe("");
    await pick.selectOption(b);
    await expect.poll(() => box.locator(".otherDrafts").count(), { timeout: 10_000 }).toBe(0);
  });

  it("判読済み・分担: 同じく", async () => {
    const box = await addInput("work");
    const { b } = await twoInARow(box, "画像", "work/status");
    await box.locator(`.workRow[data-image='${b}']`).locator(".markDone, .doneMark").first().waitFor({ timeout: 10_000 });
  });

  it("観測記録の直し: 今の記録の内容だけを出し、備考・個体・種別は別の記録へ持ち越さない", async () => {
    const box = await addInput("obs_edit");
    const { a, b } = await twoInARow(box, "観測記録", "obs_edit/records");
    const only = () => box.locator(".obsEditRecords li").evaluateAll((x) => x.map((li) => li.getAttribute("data-record")));
    expect(await only()).toEqual([b]);
    await box.locator("select[aria-label=種別]").selectOption({ index: 1 });
    await box.locator("input[aria-label=個体]").fill("打ちかけの個体");
    await box.locator("label.check", { hasText: "書き換える" }).click();
    await box.locator("textarea[aria-label=備考]").fill("打ちかけの備考");
    await box.locator("select[aria-label=対象の観測記録]").selectOption(a);
    await expect.poll(only, { timeout: 30_000 }).toEqual([a]);
    expect(await box.locator("textarea[aria-label=備考]").count()).toBe(0);
    expect(await box.locator("input[aria-label=個体]").inputValue()).toBe("");
    expect(await box.locator("select[aria-label=種別]").inputValue()).toBe("");
    expect(await box.locator(".saveObsEdit").isDisabled()).toBe(true);
  });

  it("通報: 今の記録の行だけを出す。直した行は、ほかの部品が書いても残る", async () => {
    const box = await addInput("alert");
    const { b } = await twoInARow(box, "観測記録", "alert/lines");
    expect(await box.locator(".alertLines li").evaluateAll((x) => x.map((li) => li.getAttribute("data-record")))).toEqual([b]);
    const line = box.locator(".alertLine").first();
    const text = `${await line.inputValue()}（直した行）`;
    await line.fill(text);
    // 判読済み（または取消）を書くと、部品はみな読み直す。同じ印をもう一度変えて元に戻す
    const work = page.locator("section[data-kind=input]:has([data-part=work]) .workRow").first();
    const toggle = async () => {
      const was = await work.locator(".doneMark").count();
      answered.length = 0;
      await (was ? work.getByRole("button", { name: "取消" }) : work.locator(".markDone")).click();
      await expect.poll(() => work.locator(".doneMark").count(), { timeout: 30_000 }).toBe(was ? 0 : 1);
      await expect.poll(() => answered.includes("alert/lines"), { timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(200);
    };
    await toggle();
    expect(await line.inputValue()).toBe(text);
    await toggle();
  });

  it("観測記録の確認: 一覧を続けて切り替えても、選んだ一覧の中身", async () => {
    const box = await addInput("check");
    const which = box.locator("select[aria-label=一覧]");
    await which.waitFor({ timeout: 60_000 });
    await expect.poll(() => box.locator("svg.animate-spin").count(), { timeout: 30_000 }).toBe(0);
    // 模擬データに確認の記録はないので、「すべて」だけ 1 件ある答えにする
    const item = { id: "R1", label: "前の一覧の記録", imageId: "", imageName: "", area: "", subjects: [], state: "確認済み", self: false, submittedAt: null, reviewer: "", takenAt: null, doneAt: null, records: 1, previous: false, holding: false, own: false };
    const list = /\/mikage\/input\/check\/list$/;
    await page.route(list, async (route) => {
      const all = (route.request().postData() ?? "").includes('"all"');
      if (all) await new Promise((r) => setTimeout(r, 1500));
      await route.fulfill({ json: { items: all ? [item] : [], more: false } });
    });
    answered.length = 0;
    await which.selectOption("all");
    await which.selectOption("returned");
    await expect.poll(() => answered.filter((x) => x === "check/list").length, { timeout: 30_000 }).toBe(2);
    await page.waitForTimeout(200);
    expect(await box.locator(".checkRow").count()).toBe(0);
    await box.getByText("該当する確認の記録なし").waitFor({ timeout: 10_000 });
    await which.selectOption("all");
    await box.locator(".checkRow", { hasText: "前の一覧の記録" }).waitFor({ timeout: 10_000 });
    await page.unroute(list);
  });

  it("パネルの編集で部品を変えると、題名・説明も新しい部品のもの。決めた対象の列は、表が違えば外す", async () => {
    type P = { id: string; title: string; note?: string; input?: { part: string; column?: string } };
    const panels = () => page.evaluate(() => (window as unknown as { __analysis: { dash: { layout: { peek(): { panels: P[] } } } } }).__analysis.dash.layout.peek().panels);
    const { id } = (await panels()).find((x) => x.input?.part === "review")!;
    const now = async () => { const p = (await panels()).find((x) => x.id === id)!; return [p.title, p.input, (p.note ?? "").slice(0, 7)]; };
    const dialog = page.locator("[role=dialog]");
    const edit = async (change: () => Promise<unknown>) => {
      await page.locator(`section[data-panel=${id}]`).getByRole("button", { name: /メニュー|操作|その他/ }).first().click();
      await page.getByRole("menuitem", { name: "編集…" }).click();
      await change();
      await dialog.getByRole("button", { name: "反映", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
    };
    const part = dialog.locator("select[aria-label=入力の部品]");
    await edit(async () => {
      await dialog.locator("select[aria-label=対象の列]").selectOption("IMG_ID");
      await part.selectOption("work");
    });
    expect(await now()).toEqual(["判読済み・分担", { part: "work", column: "IMG_ID" }, "選んだ画像の判"]);
    await edit(() => part.selectOption("obs_edit"));
    expect(await now()).toEqual(["観測記録の直し", { part: "obs_edit" }, "選んだ観測記録"]);
  });

  it("画面の誤りなし", () => {
    expect(errors).toEqual([]);
  });
});
