// 画面「データ管理」の「記録の付け直し」: 条件の札、対象物の切り抜きと表、選び方、付け直す先、件数、確かめるもの、実行と元に戻す。
// 分類と画面は本物の MIKAGE（QGIS_SKYWATCH の analysis_server）、付け直しの窓口は模擬（relabel-fake.ts）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { RelabelAsk, Where } from "../../src/manage/relabel-api";
import { notARead } from "./reads";
import { fakeRelabel } from "./relabel-fake";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
/** 見本の「船舶 > 貨物船」の分類 ID。 */
const CARGO = "b85a79a7-d5d7-5554-be29-bd2786fad4ea";
const COUNT = 60;

let browser: Browser;
let page: Page;
let server: ChildProcess;
let base = "";
let fake: Awaited<ReturnType<typeof fakeRelabel>>;
const errors: string[] = [];
const writes: string[] = [];

beforeAll(async () => {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, USERNAME: "root" } });
  base = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => { out += b.toString(); const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(out); if (m) ok(m[0]); });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 })).newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  fake = await fakeRelabel(page, CARGO, COUNT);
  await page.goto(`${base}#data-manage/relabel`);
  await page.locator("#manageRoot").waitFor({ timeout: 60_000 });
}, 120_000);
afterAll(async () => { server?.kill(); await browser?.close(); });

async function shoot(name: string): Promise<void> {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `data-relabel-${name}.png`) });
}
const list = () => page.getByRole("region", { name: "対象物の一覧" });
const pane = () => page.getByRole("region", { name: "付け直しの内容" });
const conds = () => page.getByRole("group", { name: "条件" });
const cards = () => list().locator(".thingCard");
const card = (n: number) => cards().nth(n);
const dialog = () => page.getByRole("dialog");
const wheres = () => fake.bodies<{ kind: string; where: Where }>("records").map((b) => b.where);
const asks = () => fake.bodies<RelabelAsk>("relabel_preview");
const facts = (name: string) => page.locator(`dl[aria-label="${name}"] > div`).evaluateAll((rows) => Object.fromEntries(rows.map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent])));
async function add(label: string): Promise<void> {
  await conds().getByRole("button", { name: "条件", exact: true }).click();
  await page.getByRole("menuitem", { name: label, exact: true }).click();
}

describe("条件", () => {
  it("条件がなければ聞かない。足した札はその場で開き、選ぶとすぐ一覧が出る", async () => {
    await list().getByText("付け直す記録を、条件で絞り込む").waitFor();
    expect(wheres()).toEqual([]);
    await add("分類");
    await dialog().getByRole("textbox", { name: "分類を検索" }).fill("貨物船");
    await dialog().getByRole("option", { name: /貨物船/ }).first().click();
    await list().getByText(`対象物 ${COUNT} 個`).waitFor();
    expect(wheres()).toEqual([{ classes: [CARGO] }]);
    await shoot("class");
    await page.keyboard.press("Escape");
    await conds().getByRole("button", { name: /^分類 船舶 › 貨物船/ }).waitFor();
  });

  it("絵は、見えている分だけ頼む。読めない絵・記録のないものは理由を出す", async () => {
    await expect.poll(() => cards().locator("img").count()).toBeGreaterThan(8);
    await cards().getByText("在の記録なし").waitFor();
    await cards().getByText("画像のファイルなし").waitFor();
    expect(new Set(fake.chips).size).toBe(fake.chips.length);
    expect(fake.chips.length).toBeLessThan(COUNT - 10);
    await shoot("cards");
  });

  it("日付・長さ・地域・衛星（空も）を足す。種類どうしは「かつ」。外を押して閉じても残る", async () => {
    await add("撮像日時");
    await dialog().getByLabel("撮像日時の始まり").fill("2020-01-01");
    await list().getByText(/^対象物/).first().click();
    await conds().getByRole("button", { name: "撮像日時 2020/1/1 から" }).waitFor();
    await add("地域");
    await dialog().getByRole("option", { name: /東京湾/ }).click();
    await page.keyboard.press("Escape");
    await add("衛星");
    await dialog().getByRole("option", { name: /衛星なし/ }).click();
    await page.keyboard.press("Escape");
    await add("長さ");
    await dialog().getByLabel("長さの下限（m）").fill("180");
    await expect.poll(() => wheres().at(-1)).toEqual({ classes: [CARGO], from: Date.UTC(2020, 0, 1) - 9 * 3600_000, areas: ["1"], length: { min: 180 }, satellites: [""] });
    const before = wheres().length;
    await shoot("conds");
    await dialog().getByLabel("長さの上限（m）").fill("100");
    await conds().getByText("長さの下限が上限より大").waitFor();
    expect(wheres().length).toBe(before);
    await page.keyboard.press("Escape");
    for (const label of ["長さ", "衛星", "地域", "撮像日時"]) await page.getByRole("button", { name: `${label}の条件を外す` }).click();
    await expect.poll(() => wheres().at(-1)).toEqual({ classes: [CARGO] });
  });

  it("多すぎれば、出さずに条件を足すように言う", async () => {
    fake.state.over = true;
    await add("文字");
    await dialog().getByRole("textbox", { name: "文字の条件" }).fill("丸");
    await list().getByText("条件に合う記録 45,210 件。条件を足して 20,000 件以下に").waitFor();
    fake.state.over = false;
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "文字の条件を外す" }).click();
    await list().getByText(`対象物 ${COUNT} 個`).waitFor();
  });
});

describe("選んで付け直す", () => {
  it("並べ替え・表。Shift で続けて選び、条件から外れたものは選んだままにしない", async () => {
    expect(await card(0).innerText()).toContain("240 m・3 件");
    await page.getByRole("combobox", { name: "並べ替え" }).selectOption("名前");
    await page.getByRole("button", { name: "並びを逆に" }).click();
    await expect.poll(() => card(0).innerText()).toContain("第58みなと丸");
    await page.getByRole("combobox", { name: "並べ替え" }).selectOption("長さ");
    await page.getByRole("tab", { name: "表" }).click();
    const rows = list().locator(".thingRow");
    await rows.nth(0).click();
    await rows.nth(4).click({ modifiers: ["Shift"] });
    await list().getByText("5 個を選択中").waitFor();
    await shoot("table");
    await page.getByRole("tab", { name: "画像" }).click();
    await add("長さ");
    await dialog().getByLabel("長さの下限（m）").fill("237");
    await list().getByText("3 個を選択中").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "長さの条件を外す" }).click();
    await list().getByText(`対象物 ${COUNT} 個`).waitFor();
    await list().getByText("3 個を選択中").waitFor();
  });

  it("新しい分類: 上の分類は、選んだ対象物から決まる。件数・移す個体・確かめるものが出る", async () => {
    await pane().getByRole("heading", { name: "3 個の対象物を付け直す" }).waitFor();
    expect(asks()).toEqual([]);
    await pane().getByRole("radio", { name: "新しい分類を作る" }).click();
    expect(await pane().getByRole("button", { name: "上の分類" }).innerText()).toBe("船舶");
    await pane().getByRole("textbox", { name: "新しい分類の名前" }).fill("コンテナ船");
    await pane().getByRole("heading", { name: "3 個の対象物を「コンテナ船」に付け直す" }).waitFor();
    await expect.poll(() => facts("書き換えるもの")).toEqual({ 対象物: "3 個", 観測記録: "15 件", 個体の登録: "1 個を「コンテナ船」へ移動", 新しい分類: "「コンテナ船」を作成" });
    const ask = asks().at(-1)!;
    expect(ask).toMatchObject({ kind: "CLASS_RELABEL", where: { classes: [CARGO] }, make: { name: "コンテナ船" } });
    expect([...ask.things].sort()).toEqual(["OB-1", "OB-2", "OB-3"]);
    expect("rest" in ask || "target" in ask).toBe(false);
    await pane().getByText("新しい分類「コンテナ船」に、「貨物船」の活動（停泊・航行）と平面図を写す").waitFor();
    await pane().getByText("通報の条件 2 件").waitFor();
    await pane().getByRole("button", { name: "一覧を見る" }).first().click();
    await dialog().getByText("船舶 › 貨物船・停泊").waitFor();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
    await pane().getByText("「貨物船」が出てくるダッシュボードなし").waitFor();
    await shoot("ask");
    await pane().getByRole("checkbox", { name: /同じ対象物の、条件の外の記録も付け直す/ }).click();
    await expect.poll(() => facts("書き換えるもの")).toMatchObject({ 観測記録: "13 件" });
    expect(asks().at(-1)!.rest).toBe(false);
    await pane().getByText("条件の外の 2 件は変えない。登録のある個体と、大分類が変わる対象物（1 個）の 1 件は付け直す").waitFor();
    // 選んだあとにほかの人が変えて、条件に合わなくなったものは変えない。そればかりなら、付け直せない
    fake.state.gone = 1;
    await pane().getByRole("checkbox", { name: /同じ対象物の、条件の外の記録も付け直す/ }).click();
    await pane().getByText("条件に合わなくなった対象物 1 個は変えない（ほかの人が先に変更）").waitFor();
    expect(await facts("書き換えるもの")).toMatchObject({ 対象物: "2 個" });
    fake.state.gone = 3;
    await pane().getByRole("textbox", { name: "新しい分類の名前" }).fill("コンテナ");
    await pane().getByText("付け直す記録なし").waitFor();
    await pane().getByText("条件に合わなくなった対象物 3 個は変えない（ほかの人が先に変更）").waitFor();
    expect(await page.locator("#btnRelabel").isDisabled()).toBe(true);
    fake.state.gone = 0;
    await pane().getByRole("textbox", { name: "新しい分類の名前" }).fill("コンテナ船");
    await expect.poll(() => facts("書き換えるもの")).toMatchObject({ 観測記録: "15 件" });
  });

  it("今ある分類は、一覧から選ぶ", async () => {
    fake.state.target = "船舶 > 漁船";
    await pane().getByRole("radio", { name: "今ある分類から選ぶ" }).click();
    await pane().getByRole("button", { name: "付け直す先の分類" }).click();
    await dialog().getByRole("textbox", { name: "付け直す先の分類を検索" }).fill("船舶");
    const first = dialog().getByRole("option").nth(1);
    const name = (await first.innerText()).split(" › ").at(-1)!;
    await first.click();
    await pane().getByRole("heading", { name: `3 個の対象物を「${name}」に付け直す` }).waitFor();
    await expect.poll(() => typeof asks().at(-1)!.target).toBe("string");
    expect("make" in asks().at(-1)!).toBe(false);
    await pane().getByRole("radio", { name: "新しい分類を作る" }).click();
    await pane().getByText("新しい分類「コンテナ船」に").waitFor();
  });

  it("見ていた中身とちがえば、書かずに新しい件数。もう一度押すと付け直し、条件は残る", async () => {
    fake.state.stale = true;
    await pane().getByRole("textbox", { name: "理由" }).fill("貨物船から分けたため");
    await page.locator("#btnRelabel:enabled").click();
    await pane().getByText("まだ付け直していない").waitFor();
    await expect.poll(() => facts("書き換えるもの")).toMatchObject({ 観測記録: "16 件" });
    await page.locator("#btnRelabel:enabled").click();
    await pane().getByRole("heading", { name: "付け直しが完了" }).waitFor({ timeout: 30_000 });
    expect(fake.bodies<{ expect: string; reason: string }>("relabel").map((b) => [b.expect, b.reason])).toEqual([["見た 15", "貨物船から分けたため"], ["新しい", "貨物船から分けたため"]]);
    expect(await facts("書き換えたもの")).toMatchObject({ 対象物: "3 個", 個体の登録: "1 個を「コンテナ船」へ移動" });
    await pane().getByRole("region", { name: "付け直さなかったもの 1 件" }).getByText("「付け直す」を押したあとに人が変えたため").waitFor();
    await list().getByText(`対象物 ${COUNT - 3} 個`).waitFor();
    expect(await list().getByText("個を選択中").count()).toBe(0);
    await conds().getByRole("button", { name: /^分類 船舶 › 貨物船/ }).waitFor();
    await shoot("done");
  });

  it("元に戻す。残した新しい分類は、理由を出す", async () => {
    await pane().getByRole("button", { name: "元に戻す…" }).click();
    await page.getByRole("dialog", { name: "分類の付け直しを元に戻す" }).getByRole("button", { name: "元に戻す", exact: true }).click();
    await pane().getByRole("heading", { name: "元に戻した" }).waitFor({ timeout: 30_000 });
    await pane().getByText("残した分類: 船舶 › コンテナ船（ほかの記録などが使っているため）").waitFor();
    await pane().getByText("付け直しのあとに人が変えたため").waitFor();
    await list().getByText(`対象物 ${COUNT} 個`).waitFor();
    await pane().getByRole("button", { name: "続けて付け直す" }).click();
    await pane().getByText("左の一覧で、付け直す対象物を選択").waitFor();
  });
});

describe("変更の記録・アドレス", () => {
  it("途中で止まった変更があれば、選べない", async () => {
    const done = fake.state.change!;
    fake.state.change = { ...done, state: "RUNNING", problem: "通信が切れた", can: { resume: true, undo: true } };
    const update = page.getByRole("navigation", { name: "データ管理の画面" }).getByRole("button", { name: "更新" });
    await update.click();
    await pane().getByRole("heading", { name: "途中で止まった変更あり" }).waitFor();
    await pane().getByText("次の付け直しは、続きを終えるか、元に戻してから").waitFor();
    expect(await cards().first().getByRole("checkbox").isDisabled()).toBe(true);
    fake.state.change = done;
    await update.click();
    await pane().getByText("左の一覧で、付け直す対象物を選択").waitFor();
  });

  it("変更の記録では「分類の付け直し」", async () => {
    await page.getByRole("navigation", { name: "データ管理の画面" }).getByRole("button", { name: "変更の記録" }).click();
    const line = page.locator(".manageChanges tbody tr").first();
    for (const text of ["分類の付け直し", "貨物船 → コンテナ船", "貨物船から分けたため", "元に戻した"]) expect(await line.innerText()).toContain(text);
  });

  it("#data-manage/relabel/<分類 ID> は、その分類だけに絞って開く。条件を変えると、もとの形に", async () => {
    await page.goto(`${base}#data-manage/relabel/${CARGO}`);
    await list().getByText(`対象物 ${COUNT} 個`).waitFor();
    expect(wheres().at(-1)).toEqual({ classes: [CARGO] });
    await page.getByRole("button", { name: "分類の条件を外す" }).click();
    await list().getByText("付け直す記録を、条件で絞り込む").waitFor();
    expect(new URL(page.url()).hash).toBe("#data-manage/relabel");
  });

  it("このページは ArcGIS に書かない。ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
