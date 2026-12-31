// ダッシュボードの隠し部品「ルーレット」（2026-12-19）: 隠しコマンドで「パネルを追加」に出し、手で書いた候補・データの列の候補で回す。
// データの列からのときは、当たりでほかのパネルを絞り込む。MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から開く。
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
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const col = (r: R, id: string, c: string) => r[id].answer!.rows.map((x) => x[r[id].answer!.columns.indexOf(c)]);
const roulette = () => page.locator("section[data-kind=roulette]");

/** 回して、止まった当たりを返す。 */
async function spin(how: "hub" | "drop" = "hub"): Promise<string> {
  const before = await roulette().locator(".rouletteWinner").count();
  if (how === "hub") await roulette().locator("button[aria-label=回す]").click();
  else await roulette().locator(".rouletteDrop").click();
  // 回している間は当たりを出さない
  if (before) await expect.poll(() => roulette().locator(".rouletteWinner").count(), { timeout: 5_000 }).toBe(0);
  await roulette().locator(".rouletteWinner").waitFor({ timeout: 20_000 });
  return (await roulette().locator(".rouletteWinner").textContent()) ?? "";
}

const SECRET = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  // 動きを減らす設定（回る時間を短く。紙吹雪なし）
  page = await browser.newPage({ viewport: { width: 1400, height: 950 }, reducedMotion: "reduce" });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  // 衛星の条件・地図・一覧（データ「衛星」）から始める（新しいダッシュボードは編集中）
  await page.click("#dashTemplates");
  await page.click(".dashTemplate[data-template=satellites]");
  await page.waitForSelector("section[data-panel=t1] [role=checkbox][aria-label=OPT-X]", { timeout: 60_000 });
  await settled();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("隠し部品「ルーレット」", () => {
  it("隠しコマンドの前は「パネルを追加」にも種類の一覧にも出ない", async () => {
    await page.click("#dashAddPanel");
    await page.locator("[role=menu]").waitFor();
    expect(await page.locator("#addRoulette").count()).toBe(0);
    expect(await page.locator("[role=menu]").textContent()).not.toContain("ルーレット");
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").waitFor({ state: "detached" });
  });

  it("入力欄の中で打っても出ない。編集中に ↑↑↓↓←→←→BA で出る", async () => {
    // 共通の条件の入力欄などに打ったキーは数えない（ここでは窓の入力欄）
    await page.click("section[data-panel=t3] button[aria-label^=パネル]");
    await page.getByRole("menuitem", { name: /編集/ }).click();
    const title = page.locator("[role=dialog] input[aria-label=題]");
    await title.focus();
    for (const k of SECRET) await page.keyboard.press(k);
    await page.keyboard.press("Escape");
    await page.locator("[role=dialog]").waitFor({ state: "detached" });
    await page.click("#dashAddPanel");
    expect(await page.locator("#addRoulette").count()).toBe(0);
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").waitFor({ state: "detached" });

    await page.locator("#dashTitle").click();
    for (const k of SECRET) await page.keyboard.press(k);
    await page.click("#dashAddPanel");
    await page.locator("#addRoulette").waitFor();
    expect(await page.locator("#addRoulette").textContent()).toContain("ルーレット（隠し部品）");
  });

  it("手で書いた候補で回す: 当たりは候補のどれか、これまでが残る", async () => {
    await page.click("#addRoulette");
    const dialog = page.locator("[role=dialog]");
    await dialog.getByText("パネルの編集（ルーレット）").waitFor();
    // 候補がないうちは反映できない
    expect(await page.locator("#panelApply").isDisabled()).toBe(true);
    await dialog.locator("input[aria-label=題]").fill("今日の当番");
    await dialog.locator("textarea[aria-label=候補]").fill("佐藤\n鈴木\n田中 *2\n\n佐藤");
    expect(await dialog.textContent()).toContain("候補 3 件");
    await dialog.locator("select[aria-label=回る時間]").selectOption("short");
    await page.click("#panelApply");
    await roulette().locator("button[aria-label=回す]").waitFor();
    expect(await roulette().locator(".rouletteBody").getAttribute("data-count")).toBe("3");
    // 同じ名前は 1 つの扇（佐藤 2・鈴木 1・田中 2）
    expect(await roulette().locator("path.rouletteSlice").count()).toBe(3);
    const first = await spin();
    expect(["佐藤", "鈴木", "田中"]).toContain(first);
    expect(await roulette().locator("path.rouletteSlice.won").getAttribute("data-label")).toBe(first);
    const second = await spin();
    expect(["佐藤", "鈴木", "田中"]).toContain(second);
    expect(await roulette().textContent()).toContain(`これまで: ${first} → ${second}`);
    // 当たりを外して回す: 次は前の当たり以外、「外した 1 件を戻す」で戻る
    const third = await spin("drop");
    expect(third).not.toBe(second);
    expect(await roulette().locator(".rouletteBody").getAttribute("data-count")).toBe("2");
    await roulette().locator(".rouletteRestore").click();
    expect(await roulette().locator(".rouletteBody").getAttribute("data-count")).toBe("3");
    // ダッシュボードに残すのは決め方だけ（当たり・これまでは残さない）
    const kept = await page.evaluate(() => JSON.stringify((window as unknown as Win).__analysis.dash.layout.value));
    expect(kept).toContain("佐藤\\n鈴木\\n田中 *2");
    expect(kept).not.toContain("これまで");
    expect(kept).not.toContain("winner");
  });

  it("データの列から: 候補はデータの値、当たりでほかのパネルを絞り込む", async () => {
    await roulette().locator("button[aria-label^=パネル]").click();
    await page.getByRole("menuitem", { name: /編集/ }).click();
    const dialog = page.locator("[role=dialog]");
    await dialog.locator("select[aria-label=候補の指定方法]").selectOption("data");
    await dialog.locator("select[aria-label=データ]").selectOption("衛星");
    await dialog.locator("select[aria-label=候補の列]").selectOption("衛星");
    await page.click("#panelApply");
    await settled();
    const sats = col(await results(), "t3", "衛星").map(String);
    expect(sats.length).toBeGreaterThan(1);
    await expect.poll(async () => roulette().locator(".rouletteBody").getAttribute("data-count")).toBe(String(sats.length));
    const won = await spin();
    expect(sats).toContain(won);
    await settled();
    // 一覧はその衛星だけ、上の欄に「ルーレット「…」」
    expect(col(await results(), "t3", "衛星")).toEqual([won]);
    const sels = await page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as { label: string }[]);
    expect(sels.map((s) => s.label)).toContain(`ルーレット「${won}」`);
    // 自分の選択では候補を絞らない
    expect(await roulette().locator(".rouletteBody").getAttribute("data-count")).toBe(String(sats.length));
  });

  it("データの列からのルーレットは、答えの前に作られても輪が出る（2026-12-20 不具合: 輪の枠を測り始めなかった）", async () => {
    // 開き直すのと同じ: いったん空にしてから同じパネルで作る（ルーレットは読み込み中の表示から始まる）
    const kept = await page.evaluate(() => JSON.parse(JSON.stringify((window as unknown as Win).__analysis.dash.layout.peek())));
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.create([], [], []));
    await roulette().waitFor({ state: "detached" });
    await page.evaluate((l) => (window as unknown as Win).__analysis.dash.create(l.panels, l.data, l.links), kept);
    await settled();
    await expect.poll(() => roulette().locator(".rouletteBody").getAttribute("data-count"), { timeout: 10_000 }).not.toBeNull();
    const n = Number(await roulette().locator(".rouletteBody").getAttribute("data-count"));
    expect(n).toBeGreaterThan(1);
    await expect.poll(() => roulette().locator("path.rouletteSlice").count(), { timeout: 10_000 }).toBe(n);
    expect(await roulette().locator("button[aria-label=回す]").count()).toBe(1);
  });

  it("エラーなし・ArcGIS へは読むだけ", () => {
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});
