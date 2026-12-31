// QGIS を閉じて起動し直したとき（2026-12-23、tsudo「合言葉の仕組み、QGIS立ち上げ直したときとかめんどくさい」→ 固定アドレス）:
// 開いたままのページに「MIKAGE の起動待ち」を出し、同じアドレスに MIKAGE が戻ったら自動でつなぎ直す。編集中のダッシュボードは残り、
// そのまま保存できる。設定ファイルが変わっていたら読み直し、ページの版が変わっていたら再読み込みを勧める。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { createServer as createWeb, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}`;
const ITEM = `${MOCK}/arcgis/sharing/rest/content/items/6d1c0f3e2b8a4c7e9f0a1b2c3d4e5f60`;
let browser: Browser;
let page: Page;
let server: ChildProcess | null = null;
let port = 0;
let tmp = "";
const errors: string[] = [];

const freePort = () => new Promise<number>((ok) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const n = (s.address() as AddressInfo).port;
    s.close(() => ok(n));
  });
});

/** MIKAGE を起動する（いつも同じ番号で）。 */
function start(config: string, html = DIST): Promise<string> {
  const p = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", html, "--config", config, "--port", String(port)], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
  server = p;
  return new Promise((ok, fail) => {
    let out = "";
    p.stdout!.on("data", (b: Buffer) => {
      out += b.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    p.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}
/** QGIS を閉じる。 */
const stop = () => new Promise<void>((ok) => {
  if (!server || server.exitCode !== null) return ok();
  server.once("exit", () => ok());
  server.kill();
  server = null;
});

type Win = { __analysis: { S: { cfg: { raw: Record<string, unknown> } | null }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Res = Record<string, { state: string; error?: string; answer?: { rows: unknown[][] } }>;
const dash = () => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  return {
    item: d.item.value as { id: string; title: string; revision: number },
    editing: d.editing.value as boolean, dirty: d.dirty.value as boolean,
    layout: d.layout.value as { panels: { id: string; title: string; kind: string }[] },
    results: d.results.value as Res,
  };
});
const back = () => page.waitForSelector("#mikageAway", { state: "detached", timeout: 30_000 });
/** 起動待ちになるまで（タブが前に出たときと同じに、すぐ見る）。 */
const away = async () => {
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForSelector("#mikageAway", { timeout: 30_000 });
};

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "mikage-restart-"));
  port = await freePort();
  const url = await start(inject("config"));
  expect(url).toBe(`http://127.0.0.1:${port}/`);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashNew", { timeout: 30_000 });
});
afterAll(async () => {
  await page?.evaluate(async () => {
    const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string; revision: number }[] };
    for (const x of v.items) {
      if (x.title.startsWith("起動し直し")) {
        await fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: x.id, revision: x.revision }) });
      }
    }
  }).catch(() => {});
  await browser?.close();
  await stop();
  rmSync(tmp, { recursive: true, force: true });
});

describe("QGIS を起動し直したとき", () => {
  it("閉じると「MIKAGE の起動待ち」。編集は続けられ、保存は理由を出して編集のまま", async () => {
    await page.evaluate((item) => {
      const d = (window as unknown as Win).__analysis.dash;
      const blank = (kind: string) => d.blankPanel(kind) as unknown as object;
      d.create([
        { ...blank("table"), id: "t", title: "通報", text: "SELECT COUNT(*) AS n FROM TBL_ALERT_LOG", x: 0, y: 0, w: 4, h: 4 },
        { ...blank("view"), id: "s", title: "通知", view: { part: "notices" }, x: 4, y: 0, w: 4, h: 4 },
        { ...blank("input"), id: "i", title: "入力", input: { part: "interests" }, x: 8, y: 0, w: 4, h: 4 },
      ], [], [], { title: "起動し直しの試し" });
      const l = d.layout.peek() as object;
      d.layout.value = { ...l, webMaps: [{ url: item, title: "港の施設と区域（サンプル）" }] };
      d.runAll();
    }, ITEM);
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as Res).t?.state === "done", null, { timeout: 60_000 });
    expect(await page.locator("#mikageAway").count()).toBe(0);

    await stop();
    await page.waitForSelector("#mikageAway", { timeout: 30_000 });
    expect(await page.textContent("#mikageAway")).toContain("QGIS で MIKAGE を起動すると自動で再接続");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.putPanel({ ...(d.blankPanel("text") as unknown as object), id: "memo", title: "閉じている間に書いたメモ", body: "残る" });
    });
    await page.click("#dashSave");
    await page.waitForSelector("#status .bad:has-text('MIKAGE に接続不可')", { timeout: 30_000 });
    expect(await dash()).toMatchObject({ editing: true, dirty: true, item: { id: "", title: "起動し直しの試し" } });
  });

  it("起動すると自動でつなぎ直し、編集はそのまま。データを読み直し、保存できる", async () => {
    await start(inject("config"));
    await back();
    await page.waitForSelector("#status .ok:has-text('MIKAGE に再接続')");
    const d = await dash();
    expect(d).toMatchObject({ editing: true, dirty: true, item: { id: "", title: "起動し直しの試し" } });
    expect(d.layout.panels.map((p) => p.title)).toEqual(["通報", "通知", "入力", "閉じている間に書いたメモ"]);
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as Res).t?.state === "done", null, { timeout: 60_000 });
    // 部品も、届かなかった知らせのままにしない
    await expect.poll(() => page.locator(".dashBoard").innerText(), { timeout: 30_000 }).not.toMatch(/MIKAGE に接続不可|部品を読み込み不可/);
    // 起動し直した MIKAGE は、Web マップを読み直したので、その中のレイヤーをまた通す
    const harbor = await page.evaluate(async (mock) => {
      const url = (window as unknown as { __analysis: { sql: { tables: { value: { name: string; url: string }[] } } } }).__analysis.sql.tables.value.find((t) => t.name === "WM_港湾施設")?.url ?? `${mock}/x`;
      return (await fetch("mikage/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, zones: true }) })).status;
    }, MOCK);
    expect(harbor).toBe(200);
    await page.click("#dashSave");
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id !== "", null, { timeout: 30_000 });
    expect((await dash()).editing).toBe(false);
  });

  it("保存したもののアドレスは、起動し直しても開く", async () => {
    const id = (await dash()).item.id;
    const at = page.url();
    expect(at).toBe(`http://127.0.0.1:${port}/#dashboard/${id}`);
    await stop();
    await start(inject("config"));
    const other = await browser.newPage();
    try {
      await other.goto(at);
      await other.waitForSelector("#dashTitle", { timeout: 60_000 });
      expect(await other.textContent("#dashTitle")).toBe("起動し直しの試し");
    } finally {
      await other.close();
    }
  });

  it("起動し直す間に設定ファイルが変わっていたら、読み直して開いているダッシュボードのまま", async () => {
    const id = (await dash()).item.id;
    await stop();
    await away();
    // （コメントつきの JSON。最後の } の前に 1 つ足す）
    const text = readFileSync(inject("config"), "utf-8").trimEnd();
    const changed = join(tmp, "config.mock.jsonc");
    writeFileSync(changed, `${text.slice(0, text.lastIndexOf("}")).trimEnd().replace(/,$/, "")},\n  "analysisCacheMinutes": 7\n}\n`);
    await start(changed);
    await back();
    await page.waitForSelector("#status .ok:has-text('設定ファイルの変更を反映')");
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.S.cfg!.raw.analysisCacheMinutes)).toBe(7);
    expect((await dash()).item.id).toBe(id);
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as Res).t?.state === "done", null, { timeout: 60_000 });
    // 一覧も読み直して、編集できる
    await page.waitForSelector("#dashEdit:not([disabled])", { timeout: 30_000 });
  });

  it("MIKAGE が新しくなっていたら、再読み込みを勧める", async () => {
    await stop();
    await away();
    const html = join(tmp, "newer.html");
    writeFileSync(html, readFileSync(DIST, "utf-8").replace(/(<meta name="mikage-analysis-version" content=")[^"]*/, "$19.9.9"));
    await start(inject("config"), html);
    await back();
    const band = page.locator("#mikageNewer");
    await band.waitFor({ timeout: 30_000 });
    expect(await band.textContent()).toContain("MIKAGE の更新あり");
  });

  it("ほかのサイトのページからは読めない（MIKAGE の設定・トークン・書き込み）", async () => {
    const site: Server = createWeb((_req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end("<title>ほかのサイト</title>"); });
    await new Promise<void>((ok) => site.listen(0, "127.0.0.1", () => ok()));
    const at = (site.address() as AddressInfo).port;
    const other = await browser.newPage();
    try {
      const got: number[] = [];
      other.on("response", (r) => { if (r.url().startsWith(`http://127.0.0.1:${port}/`)) got.push(r.status()); });
      for (const host of ["127.0.0.1", "localhost"]) {
        await other.goto(`http://${host}:${at}/`);
        const seen = await other.evaluate(async (mikage) => {
          const read = async (path: string, init: RequestInit) => {
            try {
              const r = await fetch(mikage + path, init);
              return r.type === "opaque" ? "中身は見えない" : `読めた（${r.status}）`;
            } catch {
              return "読めない";
            }
          };
          return [await read("mikage/config", {}), await read("mikage/config", { mode: "no-cors" }),
            await read("mikage/dashboards/save", { method: "POST", mode: "no-cors", body: "{}" }), await read("mikage/token", { method: "POST", mode: "no-cors", body: "{}" })];
        }, `http://127.0.0.1:${port}/`);
        expect(seen).toEqual(["読めない", "中身は見えない", "中身は見えない", "中身は見えない"]);
      }
      // MIKAGE はどれも断る（中身を見せないだけでなく、書き込みもしない）
      expect(got.length).toBe(6); // （はじめの 1 つは CORS の許可がなく、ブラウザが答えを捨てる）
      expect(new Set(got)).toEqual(new Set([403]));
    } finally {
      await other.close();
      site.close();
    }
  });

  it("ページのエラーなし", () => {
    expect(errors).toEqual([]);
  });
});
