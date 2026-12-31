// ダッシュボードの入力の部品（手元用, 2026-12-19）: 画像の評価・判読済み/分担・観測記録の確認・引き継ぎメモ。
// MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの。入力の窓口は PlainInputEnv）から開く。
// 書くのは MIKAGE（模擬サーバーの表に MIKAGE の関数で）。このページは ArcGIS へ書かない（notARead）。
// 模擬サーバーのデータはほかの e2e と共有なので、書いたものは最後に戻す（判読済み・評価・分担）。
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fetchAsPage, notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** 入力の窓口へ送った頼み（部品/住所）。 */
const asked: string[] = [];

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
const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as {
  data: { name: string; text: string }[]; panels: { id: string; kind: string; title: string; data: string; input?: { part: string } }[]; use?: string;
});
const panelOf = async (part: string) => {
  const p = (await layout()).panels.find((x) => x.kind === "input" && x.input?.part === part)!;
  return page.locator(`section[data-panel=${p.id}]`);
};

/** 模擬サーバーの表の行（Work/0 分担・1 引き継ぎメモ・2 画像の評価・3 判読済み）。 */
async function rows(layer: string, where = "1=1"): Promise<Record<string, string | number | null>[]> {
  const r = await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Record<string, string | number | null> }[] }).features.map((f) => f.attributes);
}

async function addInput(part: string): Promise<void> {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${part}`);
  await page.locator(`section[data-kind=input] [data-part=${part}]`).waitFor({ timeout: 60_000 });
}

/** 観測記録の確認の記録を 1 つ（MIKAGE の関数で。確認するのは root、提出したのは sato）。 */
function seedReview(): string {
  const code = [
    "import sys",
    "from mikage.core.analysis_server import _ask_directly",
    "from mikage.core.config import load_jsonc",
    "from mikage.core.dash_inputs.plain import PlainInputEnv",
    "from mikage.core.obs.api import reviews as rv",
    "config = load_jsonc(open(sys.argv[1], encoding='utf-8').read())",
    "env = PlainInputEnv(lambda: {'config': config}, _ask_directly)",
    "store = config['observationStores'][0]['url']",
    "found = env.client().query_all(store, '1=1', None, geometry=False, limit=2, cut=True)",
    "ids = tuple(str(r['attributes']['OBS_ID']) for r in found)",
    "r = rv.new_review(state=rv.WAITING, image_id='IMG-E2E', image_name='画像 E2E', area_name='横須賀本港', subjects=('sato',), record_ids=ids, check_notes='点検: 向きなし 1 件')",
    "env.book().reviews.save([r])",
    "print(r.label)",
  ].join("\n");
  return execFileSync(PYTHON, ["-c", code, inject("config")], { cwd: DIR, encoding: "utf-8" }).trim();
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    const m = /\/mikage\/input\/(.+)$/.exec(r.url());
    if (m) asked.push(m[1]);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("入力の部品", () => {
  it("パネルを追加 ▸ MIKAGE の入力: 1 段目の 4 部品（MIKAGE から開いたときだけ）", async () => {
    await page.click("#dashAddPanel");
    const names = await page.locator(".mikageInput").allTextContents();
    // 1 段目が先頭（2 段目・3 段目はその後ろに足す）
    expect(names.slice(0, 4)).toEqual(["画像の評価", "判読済み・分担", "観測記録の確認", "引き継ぎメモ"]);
    await page.keyboard.press("Escape");
  });

  it("画像の評価: ここで画像を選び、地名ごとの行（画像全体が先）に評価して保存。MIKAGE が評価の表に書く", async () => {
    await addInput("review");
    const l = await layout();
    expect(l.data.map((d) => d.name)).toEqual(["画像"]);
    const box = await panelOf("review");
    const pick = box.locator("select[aria-label=対象の画像]");
    await pick.locator("option").nth(1).waitFor({ state: "attached", timeout: 60_000 });
    const options = await pick.locator("option").allTextContents();
    expect(options[0]).toContain("他のパネルか、ここで画像を選択");
    const id = (await pick.locator("option").nth(1).getAttribute("value"))!;
    await pick.selectOption(id);
    const whole = box.locator(".reviewRow[data-key='']");
    await whole.waitFor({ timeout: 60_000 });
    expect(await box.locator(".reviewRow").first().getAttribute("data-key")).toBe("");
    // 評価と可視率は付いてくる（MIKAGE の「評価…」と同じ: 可は 100%、80% にすると一部）
    const visible = whole.locator("select[aria-label=画像全体の可視率]");
    const rated = () => whole.locator(".rating[aria-pressed=true]").allTextContents();
    await whole.locator(".rating", { hasText: /^可$/ }).click();
    expect(await visible.inputValue()).toBe("100");
    await visible.selectOption("80");
    expect(await rated()).toEqual(["一部"]);
    await whole.locator("button.reason").first().click();
    await whole.locator("input[aria-label=画像全体のメモ]").fill("e2e の評価");
    await box.locator(".saveReview").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/2", `IMAGE_ID='${id}'`)).map((x) => [x.RATING, x.VISIBLE_PCT, x.NOTE, x.CREATED_USER ?? x.REVIEWED_BY ?? null]), { timeout: 30_000 })
      .toEqual([["一部", 80, "e2e の評価", expect.anything()]]);
    await expect.poll(() => whole.textContent()).toContain("保存済み");
    // 評価のない行（メモだけ）は保存しないと知らせる
    const other = box.locator(".reviewRow").nth(1);
    await other.locator("input").fill("e2e のメモだけ");
    await box.getByText("評価のない行は保存しない").waitFor({ timeout: 10_000 });
    expect(await box.locator(".saveReview").isDisabled()).toBe(true);
    await other.locator("input").fill("");
    // ほかの人が画像全体の評価を直した間に、別の行だけを評価して保存: 直していない行は前の値に戻さない
    const [now] = await rows("Work/FeatureServer/2", `IMAGE_ID='${id}'`);
    await fetch(`${REST}/Work/FeatureServer/2/updateFeatures`, { method: "POST", body: new URLSearchParams({ f: "json", features: JSON.stringify([{ attributes: { OBJECTID: now.OBJECTID, NOTE: "ほかの人のメモ" } }]) }) });
    await other.locator(".rating", { hasText: /^可$/ }).click();
    await box.locator(".saveReview").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/2", `IMAGE_ID='${id}'`)).map((x) => [x.RATING, x.NOTE ?? ""]).sort(), { timeout: 30_000 })
      .toEqual([["一部", "ほかの人のメモ"], ["可", ""]].sort());
    await expect.poll(() => whole.locator("input[aria-label=画像全体のメモ]").inputValue()).toBe("ほかの人のメモ");
    await other.locator(".rating", { hasText: /^可$/ }).click();
    // 評価を外して保存: その行は消える
    await whole.locator(".rating", { hasText: /^一部$/ }).click();
    await box.locator(".saveReview").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/2", `IMAGE_ID='${id}'`)).length, { timeout: 30_000 }).toBe(0);
    expect(asked).toEqual(expect.arrayContaining(["state", "review/form", "review/save"]));
  });

  it("対象はほかのパネルで選んだ画像（画像のカードで押す）", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addImageCards");
    const card = page.locator("section[data-kind=imageCards] article[data-key]").first();
    await card.waitFor({ timeout: 60_000 });
    const key = (await card.getAttribute("data-key"))!;
    await card.click();
    const box = await panelOf("review");
    await expect.poll(async () => (await box.locator(".targetText").textContent())?.toLowerCase(), { timeout: 30_000 }).toContain(key.replace(/^id:/, ""));
    await box.locator(".reviewRow[data-key='']").waitFor({ timeout: 60_000 });
    // 1 つずつの部品（画像の評価）は、いくつも選んだらその中から選ぶ
    await page.locator("section[data-kind=imageCards] article[data-key]").nth(1).click({ modifiers: ["Control"] });
    await box.getByText("選択 2 件から").waitFor({ timeout: 30_000 });
    expect(await box.locator(`select[aria-label=対象の画像] option`).count()).toBe(2);
    await card.click();
    await expect.poll(async () => (await box.locator(".targetText").textContent())?.toLowerCase(), { timeout: 30_000 }).toContain(key.replace(/^id:/, ""));
  });

  it("判読済み・分担: 選んだ画像に判読済み・担当にする・保留・解除。MIKAGE が判読済みと分担の表に書く", async () => {
    await addInput("work");
    const box = await panelOf("work");
    const row = box.locator(".workRow").first();
    await row.locator(".markDone, .doneMark").first().waitFor({ timeout: 60_000 });
    const id = (await row.getAttribute("data-image"))!;
    // ほかの e2e（新着画像の「すべて判読済み」）で判読済みのことがある: いったん取消して、最後に戻す
    const was = await row.locator(".doneMark").count() > 0;
    if (was) {
      await row.getByRole("button", { name: "取消" }).click();
      await expect.poll(async () => (await rows("Work/FeatureServer/3", `IMAGE_ID='${id}'`)).length, { timeout: 30_000 }).toBe(0);
    }
    await row.locator(".markDone").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/3", `IMAGE_ID='${id}'`)).length, { timeout: 30_000 }).toBe(1);
    await row.locator(".doneMark").waitFor();
    await row.locator(".take").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/0", `IMAGE_ID='${id}'`)).map((x) => x.STATUS), { timeout: 30_000 }).toEqual(["作業中"]);
    await row.getByRole("button", { name: "保留" }).click();
    await expect.poll(async () => (await rows("Work/FeatureServer/0", `IMAGE_ID='${id}'`)).map((x) => x.STATUS), { timeout: 30_000 }).toEqual(["保留"]);
    await row.getByRole("button", { name: "解除" }).click();
    await expect.poll(async () => (await rows("Work/FeatureServer/0", `IMAGE_ID='${id}'`)).length, { timeout: 30_000 }).toBe(0);
    if (!was) {
      await row.getByRole("button", { name: "取消" }).click();
      await expect.poll(async () => (await rows("Work/FeatureServer/3", `IMAGE_ID='${id}'`)).length, { timeout: 30_000 }).toBe(0);
    }
  });

  it("部品で書いた判読済み・評価は同じ画面の画像のカードにもすぐ出て、カードで書いた判読済みは部品にも出る（データは読み直さない）", async () => {
    const row = (await panelOf("work")).locator(".workRow").first();
    await row.locator(".markDone, .doneMark").first().waitFor({ timeout: 60_000 });
    const id = (await row.getAttribute("data-image"))!;
    const card = page.locator(`section[data-kind=imageCards] article[data-key="id:${id}" i]`);
    await card.locator(".markDone, .undo").first().waitFor({ timeout: 60_000 });
    // （前のテストの取消が画面に出る前に見ないように、表で確かめる）
    const was = (await rows("Work/FeatureServer/3", `IMAGE_ID='${id}'`)).length > 0;
    await row.locator(was ? ".doneMark" : ".markDone").waitFor({ timeout: 30_000 });
    if (was) await row.getByRole("button", { name: "取消" }).click();
    await card.locator(".markDone").waitFor({ timeout: 30_000 });
    // 部品 → カード
    await row.locator(".markDone").click();
    await card.locator(".doneBadge").waitFor({ timeout: 30_000 });
    // カード → 部品
    await card.locator(".undo").click();
    await row.locator(".markDone").waitFor({ timeout: 30_000 });
    await card.locator(".markDone").click();
    await row.locator(".doneMark").waitFor({ timeout: 30_000 });
    // 画像の評価
    const box = await panelOf("review");
    const whole = box.locator(".reviewRow[data-key='']");
    await whole.locator(".rating", { hasText: /^一部$/ }).click();
    await box.locator(".saveReview").click();
    await card.getByText("一部").first().waitFor({ timeout: 30_000 });
    await whole.locator(".rating", { hasText: /^一部$/ }).click();
    await box.locator(".saveReview").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/2", `IMAGE_ID='${id}'`)).length, { timeout: 30_000 }).toBe(0);
    await expect.poll(() => card.getByText("一部").count(), { timeout: 30_000 }).toBe(0);
    if (!was) {
      await row.getByRole("button", { name: "取消" }).click();
      await expect.poll(async () => (await rows("Work/FeatureServer/3", `IMAGE_ID='${id}'`)).length, { timeout: 30_000 }).toBe(0);
    }
  });

  it("観測記録の確認: 確認待ちの一覧から、確認する → 記録に一言 → 確認済み", async () => {
    const label = seedReview();
    await addInput("check");
    const box = await panelOf("check");
    const item = box.locator(".checkRow", { hasText: label });
    await item.waitFor({ timeout: 60_000 });
    await item.locator("button").first().click();
    await item.locator(".reviewDetail").getByText("点検: 向きなし 1 件").waitFor({ timeout: 30_000 });
    await item.locator(".takeReview").click();
    await item.locator(".finishReview").waitFor({ timeout: 30_000 });
    expect(await item.locator(".state").textContent()).toBe("確認中");
    await item.locator("[data-record] input").first().fill("向きを確認");
    await item.locator(".finishReview").click();
    // 確認済みにした行は、一覧（確認待ち・確認中）の読み直しのあとも残って結果を見せる。一言は記録に残る
    await item.locator(".reviewDetail").getByText("「向きを確認」").waitFor({ timeout: 30_000 });
    expect(await item.locator(".state").textContent()).toBe("確認済み");
  });

  it("引き継ぎメモ: 期間と申し送りから作成し、直して保存。MIKAGE が引き継ぎメモの表に書く", async () => {
    // 9 時間前に開いたままのパネル（はじめの答えの期間を 9 時間前に）
    const old = 9 * 3600_000;
    await page.route("**/mikage/input/handover/last*", async (route) => {
      const got = await fetchAsPage(route);
      const v = await got.json();
      await route.fulfill({ response: got, json: { ...v, start: v.start - old, end: v.end - old } });
    }, { times: 1 });
    await addInput("handover");
    const box = await panelOf("handover");
    await box.locator("textarea[aria-label=申し送り]").fill("次は浦賀を優先");
    const period = async () => (await Promise.all(["期間の始まり", "期間の終わり"].map((x) => box.locator(`input[aria-label=${x}]`).inputValue()))).map((t) => Date.parse(`${t.replace(" ", "T")}:00+09:00`));
    await expect.poll(async () => (await period())[1], { timeout: 30_000 }).toBeGreaterThan(0);
    expect(Date.now() - (await period())[1]).toBeGreaterThan(old - 120_000);
    // 直していない期間は、作成したときまで
    const asked = page.waitForRequest("**/mikage/input/handover/make*");
    await box.locator(".makeMemo").click();
    const sent = (await asked).postDataJSON() as { start: number; end: number };
    expect(Math.abs(Date.now() - sent.end)).toBeLessThan(120_000);
    // 手で直した始まりは、作り直してもそのまま（終わりは今まで）
    await box.locator("textarea.memoText").waitFor({ timeout: 60_000 });
    const typed = Math.floor((sent.start - 3600_000) / 60_000) * 60_000;
    await box.locator("input[aria-label=期間の始まり]").fill(new Date(typed + old).toISOString().slice(0, 16).replace("T", " "));
    for (let i = 0; i < 2; i++) {
      const again = page.waitForRequest("**/mikage/input/handover/make*");
      const done = page.waitForResponse("**/mikage/input/handover/make*");
      await box.locator(".makeMemo").click();
      const body = (await again).postDataJSON() as { start: number; end: number };
      expect(body.start).toBe(typed);
      expect(body.end).toBeGreaterThanOrEqual(sent.end);
      sent.end = body.end;
      await done;
      await expect.poll(() => box.locator(".makeMemo").isEnabled()).toBe(true);
    }
    const memo = box.locator("textarea.memoText");
    await memo.waitFor({ timeout: 60_000 });
    expect(await memo.inputValue()).toContain("次は浦賀を優先");
    await memo.fill(`${await memo.inputValue()}\n（e2e で追記）`);
    const before = (await rows("Work/FeatureServer/1")).length;
    await box.locator(".saveMemo").click();
    await expect.poll(async () => (await rows("Work/FeatureServer/1")).length, { timeout: 30_000 }).toBe(before + 1);
    expect(JSON.stringify(await rows("Work/FeatureServer/1"))).toContain("e2e で追記");
    // 次のメモは、保存したメモの終わりから
    await expect.poll(async () => (await period())[0], { timeout: 30_000 }).toBe(Math.floor(sent.end / 60_000) * 60_000);
  });

  it("大画面: 入力の部品は表示だけ（書き込みのボタンが押せない）", async () => {
    await page.click("button:has-text('設定…')");
    await page.locator("select[aria-label=使い方]").selectOption("wall");
    await page.click("[role=dialog] button:has-text('反映')");
    expect((await layout()).use).toBe("wall");
    const box = await panelOf("review");
    await box.locator(".inputWho", { hasText: "大画面" }).waitFor();
    expect(await box.locator(".rating").first().isDisabled()).toBe(true);
    expect(await (await panelOf("work")).locator(".markDone, .take").count()).toBe(0);
  });

  it("このページは ArcGIS へ書かない（書くのは MIKAGE）・画面の誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
