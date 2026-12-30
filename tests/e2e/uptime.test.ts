// ログ分析の「稼働状況」: 確かめる PC が残したファイル（./uptime_seed.py）を MIKAGE の窓口から読んで出し、「知らせを止める」「この時間のログ」を押す。
// ArcGIS は要らない（止まっている間に見る画面なので、つながらないサーバーのままで通す）。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
// （つながらない。チケットの画面が出ることだけを見る）
const TICKETS = Object.fromEntries(["url", "projects", "options", "comments", "changes", "links", "watches", "works", "plans", "settings"]
  .map((k, i) => [k, `http://127.0.0.1:9/arcgis/rest/services/Tickets/FeatureServer/${i}`]));
let browser: Browser;
let page: Page;
let server: ChildProcess;
let tmp = "";
let shared = "";
const errors: string[] = [];

const bar = () => page.getByRole("toolbar", { name: "ログ分析" });
const list = () => page.getByRole("region", { name: "対象ごとの状態" });
const events = () => page.getByRole("region", { name: "最近の出来事" });
const pane = () => page.getByRole("complementary", { name: "選んだもの" });
const words = async (at: { innerText(): Promise<string> }) => (await at.innerText()).replace(/\s+/g, " ").trim();

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "uptime-e2e-"));
  shared = join(tmp, "uptime");
  const seed = spawnSync(PYTHON, [join(__dirname, "uptime_seed.py"), shared], { encoding: "utf8", env: { ...process.env, MIKAGE_DIR: DIR } });
  if (seed.status !== 0) throw new Error(seed.stderr);
  const config = join(tmp, "config.json");
  writeFileSync(config, JSON.stringify({ editTracking: { user: "tsudo" }, uptime: { folder: shared }, tickets: TICKETS }));
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config, "--audit-folder", join(tmp, "audit")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  // メールのリンクと同じアドレスで開く
  await page.goto(`${url}#logs/uptime`);
  await list().waitFor({ timeout: 30_000 });
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("稼働状況", () => {
  it("対象ごとの状態と数・直前 24 時間の帯、停止しているものをはじめに選ぶ", async () => {
    expect(await words(page.getByRole("status", { name: "状態ごとの数" }))).toBe("停止 1 注意 2 正常 12");
    expect(await words(bar())).toMatch(/稼働状況 最後の確認 \d\d-\d\d \d\d:\d\d（5 分おき） 知らせを止める 最新を取得$/);
    expect(await list().getByRole("rowheader").allInnerTexts()).toEqual(["ArcGIS", "画像の取り込み", "定期処理", "軌道・予報"]);
    const row = list().getByRole("row", { name: /定期照合/ });
    expect(await row.getAttribute("aria-selected")).toBe("true");
    expect(await row.getByRole("img").getAttribute("aria-label")).toMatch(/^直前 24 時間: .* 〜 今 停止$/);
    // 12 時間前の 15 分の停止も、細い線で残る
    const table = list().getByRole("row", { name: /MIKAGE の表/ }).getByRole("img");
    expect(await table.getAttribute("aria-label")).toMatch(/停止$/);
    expect((await table.locator("span[title$='停止']").boundingBox())!.width).toBeGreaterThanOrEqual(2);
    const text = await words(pane());
    expect(text).toMatch(/^停止 定期照合 .*から 1 時間 \d+ 分 分かったこと 最後の実行は .*次の実行がない 影響 撮像済み・未撮像の判定と、撮像依頼の完了が止まる 確かめること .* 最後のログ 終了（6\.8 秒） 知らせ .* 停止をメール/);
  });

  it("最近の出来事: 押すと、その間のこと", async () => {
    const rows = await Promise.all((await events().getByRole("row").all()).slice(1).map(words));
    expect(rows).toHaveLength(5);
    expect(rows.filter((r) => /続いている/.test(r))).toHaveLength(3);
    expect(rows.find((r) => r.includes("MIKAGE の表"))).toMatch(/^停止 .* 25 分で復旧 .*メール TKT-000128$/);
    expect(rows.at(-1)).toMatch(/^作業 .* サービスの再公開 20 分 なし$/);
    await events().getByRole("row", { name: /MIKAGE の表/ }).click();
    await expect.poll(() => words(pane())).toMatch(/（25 分） 分かったこと .*ORA-12514.* 知らせ .* 停止をメール .* 復旧をメール .*出来事の ID INC-/);
  });

  it("知らせを止める・再開する（書くのは共有フォルダの 1 ファイルだけ）", async () => {
    await bar().getByRole("button", { name: "知らせを止める" }).click();
    const box = page.getByRole("dialog", { name: "知らせを止める" });
    await box.getByLabel("作業の内容").fill("サーバーの更新");
    await box.getByRole("button", { name: "4 時間" }).click();
    await page.getByText(/知らせは .* まで停止中（tsudo・サーバーの更新）/).waitFor();
    const mute = JSON.parse(readFileSync(join(shared, "mute.json"), "utf8"));
    expect([mute.by, mute.title, mute.until - mute.set]).toEqual(["tsudo", "サーバーの更新", 4 * 3_600_000]);
    await bar().getByRole("button", { name: "知らせを再開" }).click();
    await bar().getByRole("button", { name: "知らせを止める" }).waitFor();
    expect(await page.getByText("停止中（").count()).toBe(0);
  });

  it("共有フォルダにつながらないときは、前に読んだものを残して理由を出す", async () => {
    renameSync(shared, `${shared}-away`);
    await bar().getByRole("button", { name: "最新を取得" }).click();
    await page.getByText(/結果の共有フォルダに接続不可/).waitFor();
    expect(await list().count()).toBe(1);
    renameSync(`${shared}-away`, shared);
    await bar().getByRole("button", { name: "最新を取得" }).click();
    await expect.poll(() => page.getByText(/結果の共有フォルダに接続不可/).count()).toBe(0);
  });

  it("この時間のログ: 「失敗の原因」を、その出来事の期間で。アドレスも画面に合わせる", async () => {
    await list().getByRole("row", { name: /定期照合/ }).click();
    await pane().getByRole("button", { name: "この時間のログ" }).click();
    await page.getByRole("region", { name: "原因ごとのまとめ" }).waitFor();
    const [from, to] = [await bar().getByLabel("期間の始め").inputValue(), await bar().getByLabel("期間の終わり").inputValue()];
    const hours = (Date.parse(to) - Date.parse(from)) / 3_600_000;
    expect(hours).toBeGreaterThan(1.5);
    expect(hours).toBeLessThan(2);
    expect(await page.evaluate(() => location.hash)).toBe("#logs");
    await bar().getByText("稼働状況").click();
    await list().waitFor();
    expect(await page.evaluate(() => location.hash)).toBe("#logs/uptime");
  });

  it("停止のチケット: 一覧の番号と「チケットを開く」から、チケットの画面へ", async () => {
    expect(await events().getByRole("link", { name: "TKT-000128" }).getAttribute("href")).toBe("#tickets/TKT-000128");
    await list().getByRole("row", { name: /定期照合/ }).click();
    await pane().getByRole("link", { name: "チケットを開く" }).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#tickets/TKT-000131");
    await expect.poll(() => list().isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });
});
