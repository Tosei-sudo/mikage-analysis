// ログ分析のタブ: 模擬サーバーを、サーバーのログつき・桁の足りない列 PIXEL_Y・42 秒進んだ時計で立て、実際に断られた保存の
// 監査ログ（この PC と、時計が 10 秒遅れた PC-02。./logs_seed.py）と突き合わせる。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const PORT = Number(process.env.LOGS_MOCK_PORT || 8794);
let browser: Browser;
let page: Page;
let url = "";
let config = "";
let tmp = "";
const running: ChildProcess[] = [];
const errors: string[] = [];
/** 模擬サーバーへページが直接送ったもの（ログの管理 API はページからは呼ばない）。 */
const asked: string[] = [];

async function until(address: string): Promise<void> {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(address)).ok) return;
    } catch { /* まだ立っていない */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`立たない: ${address}`);
}

function start(...more: string[]): Promise<string> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config, ...more], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  running.push(server);
  return new Promise((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

const groups = () => page.getByRole("region", { name: "原因ごとのまとめ" });
const list = () => page.getByRole("region", { name: "時刻順" });
const detail = () => page.getByRole("complementary", { name: "選んだ失敗" });
const bar = () => page.getByRole("toolbar", { name: "ログ分析" });
/** 読み終わるまで（読んでいる間は「取消」）。 */
const done = () => bar().getByRole("button", { name: "最新を取得" }).waitFor({ timeout: 30_000 });

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "logs-e2e-"));
  const [data, here, shared] = ["data", "here", "shared"].map((n) => join(tmp, n));
  mkdirSync(shared);
  running.push(spawn(PYTHON, [join(DIR, "scripts", "mock_esri", "mock_esri.py"), "--data", data, "--port", String(PORT), "--reset", "--quiet", "--server-logs",
    "--whole-digits", "PIXEL_Y=5", "--clock-ahead", "42"], { stdio: "inherit" }));
  await until(`http://127.0.0.1:${PORT}/arcgis/rest/services?f=json`);
  config = join(tmp, "config.logs.json");
  const seed = spawnSync(PYTHON, [join(__dirname, "logs_seed.py"), join(data, "config.mock.jsonc"), config, here, shared], { encoding: "utf8", env: { ...process.env, MIKAGE_DIR: DIR } });
  if (seed.status !== 0) throw new Error(seed.stderr);
  url = await start("--audit-folder", here);
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => { if (r.url().includes(`:${PORT}/`)) asked.push(r.url()); });
  await page.goto(`${url}#logs`);
  await bar().waitFor({ timeout: 30_000 });
  // 日付の変わり目に流しても同じになるように
  await bar().getByLabel("期間").selectOption("hour");
  // 開いた直後は、まだ読み始めていなくて「最新を取得」が出ていることがある: 行が出てから、読み終わるのを待つ
  await groups().getByRole("row", { name: /ORA-01438/ }).waitFor({ timeout: 30_000 });
  await done();
});

afterAll(async () => {
  await browser?.close();
  for (const p of running) p.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("ログ分析", () => {
  it("断られた保存を、サーバーのログと突き合わせて原因ごとにまとめる", async () => {
    const row = groups().getByRole("row", { name: /ORA-01438/ });
    expect(await row.count()).toBe(1);
    const text = (await row.innerText()).replace(/\s+/g, " ");
    // この PC の 2 回と、PC-02 の 1 回（この PC の行は共有フォルダにもあるが、1 つに数える）
    expect(text).toMatch(/数値が列の桁数を超過 TBL_OBSERVATION 3 2 人 .* 3 行と一致/);
    expect((await groups().getByRole("row", { name: /E102/ }).innerText()).replace(/\s+/g, " ")).toMatch(/ 3 1 人 .* なし/);
    expect(await groups().getByText("サーバーのみ").count()).toBe(0);
    expect(await page.getByRole("status", { name: "読み取りの様子" }).innerText()).toMatch(/時計の差: サーバーが 4[12]\.\d 秒進み（補正して並べ替え済み）/);
  });

  it("選んだ失敗: 断られた列と値・対処・対応するサーバーのログ", async () => {
    await groups().getByRole("row", { name: /ORA-01438/ }).click();
    const text = () => detail().innerText();
    // いちばん新しい失敗は PC-02（10 秒遅れの時計も直して最後に並ぶ）
    await expect.poll(text).toContain("suzuki（PC-02）");
    expect(await detail().getByRole("region", { name: "断られた列と値" }).locator("tr[data-first]").innerText()).toMatch(/PIXEL_Y\s+188,000（整数 6 桁）/);
    expect(await text()).toContain("NUMBER(38,8)");
    expect(await text()).toContain("ORA-01438: value larger than specified precision");
    expect(await text()).not.toContain("確認用のメモ");
    expect(await list().locator('tr[data-of="failure"]').count()).toBe(1);
    expect(await list().locator('tr[data-of="matched"][data-side="server"]').count()).toBe(1);
    await detail().getByRole("button", { name: "前の失敗" }).click();
    await expect.poll(text).toContain("PIXEL_Y");
    await expect.poll(text).toContain("sato");
    await detail().getByRole("button", { name: "詳細をコピー" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/【ORA-01438 数値が列の桁数を超過】[\s\S]*→ PIXEL_Y = 203,456\.5（整数 6 桁）/);
  });

  it("チケットを作成: 選んだ失敗の内容を入れて、登録の窓を開く。作ったあとは、同じエラーのチケットとして出る", async () => {
    await detail().getByRole("button", { name: "チケットを作成…" }).click();
    const box = page.getByRole("dialog", { name: "新規チケット" });
    await expect.poll(() => box.getByLabel("題名", { exact: true }).inputValue(), { timeout: 30_000 }).toBe("数値が列の桁数を超過（TBL_OBSERVATION）");
    expect(await box.getByLabel("内容", { exact: true }).inputValue()).toMatch(/^ログ分析の「原因ごとのまとめ」から作成[\s\S]*【ORA-01438 数値が列の桁数を超過】/);
    await box.getByRole("button", { name: "作成", exact: true }).click();
    await page.getByRole("article").getByText("ORA-01438").first().waitFor();
    await page.getByRole("tab", { name: "ログ分析" }).click();
    await detail().getByRole("button", { name: "チケットを作成…" }).click();
    const same = detail().getByRole("group", { name: "同じエラーのチケット" });
    await same.getByRole("button", { name: /^TKT-\d+\s*数値が列の桁数を超過/ }).waitFor();
    await same.getByRole("button", { name: "新しく作成…" }).waitFor();
  });

  it("時刻順の一覧: 絞り込み・成功した操作・行を押して選ぶ", async () => {
    expect(await list().getByRole("row").filter({ hasText: "画像を開く" }).count()).toBe(0);
    await bar().getByLabel("成功した操作も").click();
    await done();
    await expect.poll(() => list().getByRole("row").filter({ hasText: "画像を開く" }).count()).toBe(1);
    await list().getByLabel("文字で絞り込み").fill("E102");
    await expect.poll(() => list().getByLabel("行の数").innerText()).toBe("1 行");
    await list().getByRole("row").filter({ hasText: "E102" }).click();
    await expect.poll(() => detail().innerText()).toContain("応答なし");
    await list().getByLabel("文字で絞り込み").fill("");
  });

  it("SQL の表 LOGS で集計", async () => {
    await groups().getByRole("button", { name: "SQL で集計" }).click();
    await page.locator("#sqlView").getByRole("button", { name: "実行", exact: true }).click();
    const table = page.locator("#sqlView .resultTable");
    await expect.poll(async () => (await table.innerText()).replace(/\s+/g, " "), { timeout: 30_000 }).toMatch(/数値が列の桁数を超過 TBL_OBSERVATION \d{4}-\d\d-\d\d [123] /);
    await page.getByRole("tab", { name: "ログ分析" }).click();
  });

  it("CSV に保存し、監査ログに残る", async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), list().getByRole("button", { name: "CSV で保存…" }).click()]);
    const text = readFileSync((await file.path())!, "utf-8");
    expect(text.split(/\r?\n/)[0]).toMatch(/^\uFEFFTIME,SIDE,LEVEL,/);
    expect(text).toContain("PIXEL_X,PIXEL_Y");
    const logged = () => readdirSync(join(tmp, "here")).filter((n) => n.endsWith(".jsonl")).map((n) => readFileSync(join(tmp, "here", n), "utf-8")).join("");
    await expect.poll(logged, { timeout: 15_000 }).toMatch(/"action": ?"web-log"/);
  });

  it("Web のエラーと操作: 開いたダッシュボードの読み込みの失敗が、監査ログに残って「Web」で並ぶ", async () => {
    type Dash = Record<string, ((...x: unknown[]) => unknown) & { value: unknown }>;
    const lines = () => readdirSync(join(tmp, "here")).filter((n) => n.endsWith(".jsonl")).flatMap((n) => readFileSync(join(tmp, "here", n), "utf-8").split("\n").filter(Boolean).map((l) => JSON.parse(l)))
      .filter((r) => r.detail?.page === "統合データ分析" && /^(web-(read|shown|script|window)|web-dashboard)$/.test(r.action));
    const id = await page.evaluate(async () => {
      const d = (window as unknown as { __analysis: { dash: Dash } }).__analysis.dash;
      const panel = (x: string, title: string, y: number) => ({ ...(d.blankPanel("table") as object), id: x, title, x: 0, y, w: 12, h: 4, text: "SELECT REQ_ID, REQ_NAME FROM TBL_IMAGING_REQUEST WHERE REQ_NAME <> '秘密の名前'" });
      const made = await fetch("mikage/dashboards/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "朝の確認", layout: { ...(d.layout.value as object), panels: [panel("p1", "依頼の一覧", 0), panel("p2", "依頼の表", 4)] } }) });
      return ((await made.json()) as { item: { id: string } }).item.id;
    });
    // 撮像依頼の表だけ、サーバーが断る（直接でも MIKAGE 経由でも）
    const refuse = (r: import("playwright").Route) => {
      const asks = `${r.request().url()} ${decodeURIComponent(r.request().postData() ?? "")}`;
      return /Request[^ ]*\/query/i.test(asks) ? r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ error: { code: 500, message: "Unable to perform query operation.", details: [] } }) }) : r.fallback();
    };
    await page.route("**/*", refuse);
    await page.evaluate((x) => {
      const a = (window as unknown as { __analysis: { dash: Dash; showView: (v: string) => void } }).__analysis;
      a.showView("dashboard");
      return a.dash.open(x);
    }, id);
    await expect.poll(() => page.locator(".dashGrid").innerText(), { timeout: 30_000 }).toContain("Unable to perform query operation.");
    await expect.poll(() => lines().filter((r) => r.action === "web-read").length, { timeout: 15_000 }).toBeGreaterThan(0);
    await page.unroute("**/*", refuse);
    expect(lines().find((r) => r.action === "web-dashboard")).toMatchObject({ kind: "open", target: "朝の確認", result: "ok", detail: { id } });
    const wrong = lines().filter((r) => r.kind === "error");
    // 2 つのパネルに出ても、失敗は 1 行
    expect(wrong.map((r) => [r.action, r.error, r.detail.screen, r.detail.panels])).toEqual([["web-read", "Unable to perform query operation.", "ダッシュボード「朝の確認」", ["依頼の一覧", "依頼の表"]]]);
    expect(JSON.stringify(lines())).not.toContain("秘密の名前");

    await page.getByRole("tab", { name: "ログ分析" }).click();
    await bar().getByRole("button", { name: "最新を取得" }).click();
    await done();
    await list().getByLabel("文字で絞り込み").fill("web");
    await expect.poll(() => list().getByRole("row").filter({ hasText: "ダッシュボードを開く" }).count()).toBe(1);
    const row = list().getByRole("row").filter({ hasText: "Unable to perform query operation." });
    expect((await row.innerText()).replace(/\s+/g, " ")).toMatch(/Web・エラー root.* エラー（サーバーの読み込み） ｜ TBL_IMAGING_REQUEST ｜ Unable to perform query operation\. ｜ ダッシュボード「朝の確認」 ▸ 依頼の一覧、依頼の表/);
    await row.click();
    await expect.poll(() => detail().innerText()).toMatch(/画面\s+ダッシュボード「朝の確認」\s+パネル\s+依頼の一覧、依頼の表\s+表\s+TBL_IMAGING_REQUEST/);
    await list().getByLabel("文字で絞り込み").fill("");
  });

  it("サーバーのログのファイルを足す（読めないファイルは断る）", async () => {
    const at = new Date(Date.now() - 60_000);
    const p = (n: number) => String(n).padStart(2, "0");
    const time = await page.evaluate((ms) => { const d = new Date(ms); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()]; }, at.getTime());
    const [y, mo, d, h, mi, s] = time;
    const log = join(tmp, "server.log");
    writeFileSync(log, `<Msg time="${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:${p(s)},000" type="SEVERE" code="9" source="Requests.MapServer" machine="GIS02" user="" elapsed="" requestID="">Underlying DBMS error [ORA-01653: unable to extend table MIKAGE.TBL_IMAGING_REQUEST]</Msg>\n`);
    const bad = join(tmp, "memo.txt");
    writeFileSync(bad, "ただの文");
    await page.getByLabel("ログのファイル").setInputFiles([log, bad]);
    await expect.poll(() => groups().getByRole("row", { name: /ORA-01653/ }).innerText().catch(() => "")).toMatch(/データベースの空き容量が不足[\s\S]*TBL_IMAGING_REQUEST[\s\S]*サーバーのみ/);
    await expect.poll(() => page.locator("#status").innerText()).toContain("memo.txt");
    await page.getByRole("button", { name: "server.log を外す" }).click();
    await expect.poll(() => groups().getByRole("row", { name: /ORA-01653/ }).count()).toBe(0);
  });

  it("MIKAGE のバージョン: 人と PC ごとの最後の起動・古いものの絞り込み・CSV・足したファイル", async () => {
    const people = () => page.getByRole("region", { name: "利用者ごとのバージョン" });
    const rows = async () => (await people().locator("tbody tr").allInnerTexts()).map((t) => t.replace(/\s+/g, " "));
    await bar().getByRole("radio", { name: "MIKAGE のバージョン" }).click();
    await done();
    expect(await bar().getByLabel("サーバーのログ").count()).toBe(0);
    await expect.poll(rows).toEqual([
      expect.stringMatching(/^suzuki PC-02 0\.4\.0（2026-12-21 18:30） 古い（最新の 3 日前） 3\.34\.4 /),
      // このページの保存（root）には、MIKAGE の起動の行がない
      expect.stringMatching(/^root .* 不明 不明 — 不明 /),
      expect.stringMatching(/^tanaka PC-03 0\.4\.0（日時なし） 新旧不明 3\.34\.4 /),
      expect.stringMatching(/^sato .* 0\.4\.0（2026-12-24 18:30） 最新 3\.34\.4 /),
    ]);
    expect(await page.getByRole("status", { name: "バージョンのまとめ" }).innerText()).toMatch(/4 人・3 台[\s\S]*最新: 0\.4\.0（2026-12-24 18:30） 1 台[\s\S]*古いバージョン 1 台/);
    // ほかの PC の監査ログのファイル（送信先フォルダにない分）
    const log = join(tmp, "audit-pc04.jsonl");
    writeFileSync(log, `${JSON.stringify({ time: new Date(Date.now() - 60_000).toISOString(), user: "ito", computer: "PC-04", session: "f", seq: 1, kind: "session", action: "start", target: "", result: "ok", detail: { plugin: "0.4.0.20261221093000", qgis: "3.34.4-Prizren" }, error: "" })}\n`);
    await page.getByLabel("ログのファイル").setInputFiles([log]);
    await people().getByLabel("古いバージョンだけ").click();
    await expect.poll(async () => (await rows()).map((t) => t.split(" ")[0]).sort()).toEqual(["ito", "suzuki"]);
    const [file] = await Promise.all([page.waitForEvent("download"), people().getByRole("button", { name: "CSV で保存…" }).click()]);
    expect(readFileSync((await file.path())!, "utf-8")).toMatch(/^\uFEFFUSER_NAME,COMPUTER,TOOL,VERSION,MADE_AT,STATE,[\s\S]*suzuki,PC-02,,0\.4\.0\.20261221093000,2026-12-21 18:30:00,古い（最新の 3 日前）,/);
    await people().getByLabel("古いバージョンだけ").click();
    // 右の台数を押すと、そのバージョンだけ
    const count = page.getByRole("complementary", { name: "バージョンごとの台数" });
    await count.getByRole("row", { name: /2026-12-21 18:30/ }).click();
    await expect.poll(rows).toHaveLength(2);
    await count.getByRole("button", { name: "絞り込みを解除" }).click();
    await expect.poll(rows).toHaveLength(5);
    await page.getByRole("button", { name: "audit-pc04.jsonl を外す" }).click();
    await bar().getByRole("radio", { name: "失敗の原因" }).click();
    await expect.poll(() => groups().getByRole("row", { name: /ORA-01438/ }).count()).toBe(1);
  });

  it("開発者グループでない人にはタブが出ない。サーバーのログはページから直接は読まない", async () => {
    const other = await start("--roles", "OBSERVER");
    const p = await browser.newPage();
    await p.goto(`${other}#logs`);
    await p.waitForFunction(() => Boolean((window as unknown as { __analysis: { S: { cfg: unknown } } }).__analysis?.S.cfg), null, { timeout: 30_000 });
    expect(await p.getByRole("tab", { name: "ログ分析" }).count()).toBe(0);
    expect(await p.locator("#logsView").count()).toBe(0);
    await p.close();
    expect(asked.filter((u) => /\/admin\//.test(u))).toEqual([]);
    expect(errors).toEqual([]);
  });
});
