// 表示の部品「上限シミュレーション」（A6）と「撮れそうにない依頼」（B3）: 模擬サーバーの撮像依頼の台帳・出力履歴・年間撮像上限・
// 衛星カタログ・障害情報をこのページが読み（query だけ）、MIKAGE の日次の計算と同じ計算（衛星のパスで割り当て）で試算する。
// MIKAGE が同じ表を上限シミュレーションの画面と同じに読んで回した答え（tests/e2e/limit_check.py）と、合計・期限切れが同じかを見る。
// ArcGIS へは書かない。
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

interface PyLimits { requests: number; satellites: number; base: [string, number][]; trial: [string, number][]; expired: string[] }

/** MIKAGE（の上限シミュレーション）が模擬サーバーの表を読んで回した答え。 */
function mikageLimits(ask: { start: string; days: number; now: number; change: Record<string, unknown> }): Promise<PyLimits> {
  return new Promise((ok, fail) => {
    const py = spawn(PYTHON, [join(__dirname, "limit_check.py")], { env: { ...process.env, MIKAGE_DIR: DIR }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    py.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    py.stderr.on("data", (b: Buffer) => { err += b.toString(); });
    py.on("exit", (code) => (code === 0 ? ok(JSON.parse(out) as PyLimits) : fail(new Error(`limit_check.py（${code}）: ${err}`))));
    py.stdin.end(JSON.stringify({ config: inject("config"), ...ask }));
  });
}

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown }> } };

/** 合計の表: 項目 → [設定の値, 試算, 差]。 */
async function sums(): Promise<Record<string, [number, number, string]>> {
  const rows = await page.locator(".limitSum tbody tr").evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent ?? "")));
  return Object.fromEntries(rows.map(([label, b, t, d]) => [label, [Number(b), Number(t), d]]));
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew").catch(() => undefined);
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("上限シミュレーション", () => {
  it("パネルを追加 ▸ 表示 ▸ 上限シミュレーション: 設定の値のシステムの表", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-limit_sim");
    await page.waitForSelector(".limitSim");
    const systems = await page.locator(".limitSystems tbody tr").evaluateAll((trs) => trs.map((tr) => tr.getAttribute("data-system")));
    expect(systems).toEqual(["MOCK-OPT", "MOCK-SAR"]);
    expect(await page.locator(".limitSystems tr[data-system=MOCK-OPT] input[aria-label$=件数上限]").inputValue()).toBe("10");
  });

  it("試算: 設定の値と試算の合計・期限切れが MIKAGE と同じ（衛星のパスで割り当て）", async () => {
    // MOCK-OPT の件数上限を 1 に（ほかは設定の値）
    const inputs = page.locator(".limitSystems tr[data-system=MOCK-OPT] input");
    const values = await inputs.evaluateAll((xs) => xs.map((x) => (x as HTMLInputElement).value));
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    await inputs.nth(0).fill("1");
    const start = await page.locator(".limitSim input[aria-label=開始日]").inputValue();
    const now = Date.now();
    await page.click(".limitSim button[data-act=run]");
    await page.waitForSelector(".limitSimStatus");
    expect(await page.locator(".limitSimStatus").textContent()).toMatch(/から 14 日・依頼 \d+ 件で試算（台帳への書き込みなし）/);
    const py = await mikageLimits({
      start, days: 14, now,
      change: { "MOCK-OPT": { enabled: true, count: 1, scenes: num(values[1]), quota: Object.fromEntries([["定点", num(values[2])], ["臨時", num(values[3])]].filter(([, v]) => v !== null)) } },
    });
    expect(py.satellites).toBeGreaterThan(0);
    expect(py.trial).not.toEqual(py.base); // 件数上限 1 で回送が出る
    const s = await sums();
    expect(Object.keys(s)).toEqual(py.base.map(([label]) => label));
    expect(Object.fromEntries(Object.entries(s).map(([k, [b]]) => [k, b]))).toEqual(Object.fromEntries(py.base));
    expect(Object.fromEntries(Object.entries(s).map(([k, [, t]]) => [k, t]))).toEqual(Object.fromEntries(py.trial));
    expect(s["採用"][0]).toBeGreaterThan(0);
    await page.click(".limitSim [role=tab]:has-text('期限切れ')");
    const expired = await page.locator(".limitExpired tbody tr").evaluateAll((trs) => trs.map((tr) => tr.getAttribute("data-request")));
    expect([...expired].sort()).toEqual(py.expired);
    await page.click(".limitSim [role=tab]:has-text('合計')");
    await page.click(".limitSim button:has-text('設定の値に戻す')");
  });

  it("システムを使わないと採用が 0 に。日ごと・設定の値に戻す", async () => {
    // 両方のシステムを使わない: 採用は 0、ほかの見送りへ
    for (const sys of ["MOCK-OPT", "MOCK-SAR"]) await page.locator(`.limitSystems tr[data-system=${sys}] button[role=checkbox]`).click();
    await page.click(".limitSim button[data-act=run]");
    await expect.poll(async () => (await sums())["採用"][1]).toBe(0);
    const s = await sums();
    expect(s["該当システムなし"][1]).toBeGreaterThanOrEqual(s["該当システムなし"][0]);
    // 日ごと（14 日）
    await page.click(".limitSim [role=tab]:has-text('日ごと')");
    expect(await page.locator(".limitDays tbody tr").count()).toBe(14);
    // 設定の値に戻す
    await page.click(".limitSim button:has-text('設定の値に戻す')");
    expect(await page.locator(".limitSystems button[role=checkbox][data-state=checked]").count()).toBe(2);
  });

  it("日数の欄は打ち終えて（Enter・欄を離れて）確定し、範囲の外は端の値に", async () => {
    const days = page.locator(".limitSim input[aria-label=日数]");
    await days.click();
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    expect(await days.inputValue()).toBe("");
    await page.keyboard.type("21");
    expect(await days.inputValue()).toBe("21");
    await page.click(".limitSim button[data-act=run]");
    await expect.poll(() => page.locator(".limitSimStatus").textContent(), { timeout: 60_000 }).toContain("から 21 日・");
    await days.fill("999");
    await days.press("Enter");
    expect(await days.inputValue()).toBe("60");
    await days.fill("14");
    await days.press("Enter");
  });

  it("開いたままで日付が変わったら、手で変えていない開始日は試算のときの明日に", async () => {
    const start = page.locator(".limitSim input[aria-label=開始日]");
    const first = await start.inputValue();
    const next = new Date(Date.parse(`${first}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    const later = new Date(Date.parse(`${first}T00:00:00Z`) + 3 * 86400_000).toISOString().slice(0, 10);
    const run = async (day: string) => {
      await page.click(".limitSim button[data-act=run]");
      await expect.poll(() => page.locator(".limitSimStatus").textContent(), { timeout: 60_000 }).toContain(`${day} から 14 日・`);
      expect(await start.inputValue()).toBe(day);
    };
    await page.evaluate(() => { const w = window as unknown as { realNow?: () => number }; const real = Date.now.bind(Date); w.realNow = real; Date.now = () => real() + 86400_000; });
    await run(next);
    await start.fill(later);
    await run(later);
    await page.evaluate(() => { Date.now = (window as unknown as { realNow: () => number }).realNow; });
    await start.fill(first);
    await run(first);
  });

  it("期限切れの依頼を押すと選択に", async () => {
    await page.click(".limitSim button[data-act=run]");
    await page.click(".limitSim [role=tab]:has-text('期限切れ')");
    const row = page.locator(".limitExpired tbody tr").first();
    if (await row.count()) {
      const id = await row.getAttribute("data-request");
      await row.click();
      await expect.poll(async () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.value as { tuples: unknown[][] }[]).flatMap((x) => x.tuples.map((t) => String(t[0]))))).toEqual([id]);
      await page.keyboard.press("Escape");
    }
  });
});

describe("設定ファイルの読み直し", () => {
  it("MIKAGE につなぎ直して設定ファイルが変わったら、新しい設定のシステムの表に。前の試算は消す", async () => {
    const systems = () => page.locator(".limitSystems tbody tr").evaluateAll((trs) => trs.map((tr) => tr.getAttribute("data-system")));
    const reread = (one: boolean) => page.evaluate((only) => {
      const s = (window as unknown as { __analysis: { S: { cfg: { raw: { requestExports: unknown[] } } } }; before?: unknown[] }).__analysis.S;
      const w = window as unknown as { before?: unknown[] };
      w.before ??= s.cfg.raw.requestExports;
      s.cfg = { ...s.cfg, raw: { ...s.cfg.raw, requestExports: only ? w.before.slice(0, 1) : w.before } };
      window.dispatchEvent(new CustomEvent("mikage:config"));
    }, one);
    expect(await page.locator(".limitSimStatus").count()).toBe(1);
    await reread(true);
    await expect.poll(systems).toEqual(["MOCK-OPT"]);
    expect(await page.locator(".limitSimStatus").count()).toBe(0);
    await reread(false);
    await expect.poll(systems).toEqual(["MOCK-OPT", "MOCK-SAR"]);
  });
});

describe("撮れそうにない依頼", () => {
  it("期間内1回の依頼ごとの見込み（期限切れが先頭）", async () => {
    // 1 分ごとの見直しを、このテストでは 0.2 秒ごとに
    await page.evaluate(() => { const real = window.setInterval.bind(window); Object.assign(window, { setInterval: (f: () => void, ms: number) => real(f, ms === 60_000 ? 200 : ms), realEvery: real }); });
    await page.click("#dashAddPanel");
    await page.click("#addView-hard_requests");
    await page.waitForSelector(".hardStatus", { timeout: 60_000 });
    expect(await page.locator(".hardStatus").textContent()).toMatch(/から \d+ 日・設定の値で試算（台帳への書き込みなし）/);
    await page.locator(".hardRequests input[type=checkbox]").check();
    const outlooks = await page.locator(".hardRow").evaluateAll((xs) => xs.map((x) => x.getAttribute("data-outlook")));
    expect(outlooks.length).toBeGreaterThan(0);
    const rank = (o: string | null) => (o === "期限切れ" ? 0 : o === "未定" ? 1 : 2);
    expect(outlooks.map(rank)).toEqual([...outlooks.map(rank)].sort());
    const bad = outlooks.filter((o) => o === "期限切れ").length;
    expect(await page.locator(".hardCount").textContent()).toBe(`期限切れの見込み ${bad} 件`);
  });

  it("開いたまま日付が変わったら試算し直す（前の日の「明日から」のまま残さない）", async () => {
    const from = async () => ((await page.locator(".hardStatus").textContent()) ?? "").slice(0, 10);
    const before = await from();
    const next = new Date(Date.parse(`${before}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    await page.evaluate(() => { const real = Date.now; Object.assign(window, { realNow: real }); Date.now = () => real.call(Date) + 86_400_000; });
    await expect.poll(from, { timeout: 60_000 }).toBe(next);
    await page.evaluate(() => { const w = window as unknown as { realNow: () => number; realEvery: typeof setInterval }; Date.now = w.realNow; window.setInterval = w.realEvery; });
  });

  it("ArcGIS へは書かない・誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
