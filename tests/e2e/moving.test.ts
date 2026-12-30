// 表示の部品「移動体（AIS・ADS-B）」（A14、2026-12-20）: 設定ファイルの movingFeeds をブラウザから直接（SSE、CORS あり）と、
// CORS のない定期取得は MIKAGE の中継（mikage/view/moving/poll）で。履歴ファイル（CSV）は時刻を送る。ほかのパネルで選んだ画像の
// 撮像時刻に合わせる。MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から開く。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
let tmp = "";
const feeds: Server[] = [];
let ssePort = 0;
let pollPort = 0;
const errors: string[] = [];
const writes: string[] = [];
/** MIKAGE の中継の答え（状態）と、CORS のない定期取得へブラウザが直接行った数。 */
const relayed: number[] = [];
let pollAsked = 0;

/** 船 2 隻（SSE。CORS を許す）。つないだらすぐと、1 秒ごとに今の位置。 */
function sseServer(): Promise<number> {
  const s = createServer((req, res) => {
    if (req.url !== "/events") return void res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
    const send = () => {
      const now = Date.now();
      const k = (now % 600_000) / 600_000;
      res.write(`data: ${JSON.stringify({ vessels: [
        { mmsi: 431000001, name: "MIKAGE MARU", lat: 35.30 + k * 0.01, lon: 139.65, cog: 0, sog: 12, time: new Date(now).toISOString() },
        { mmsi: 431000002, name: "SKYWATCH", lat: 35.25, lon: 139.70 + k * 0.01, heading: 90, sog: 8, time: new Date(now).toISOString() },
      ] })}\n\n`);
    };
    send();
    const id = setInterval(send, 1000);
    req.on("close", () => clearInterval(id));
  });
  feeds.push(s);
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as AddressInfo).port)));
}

/** 航空機 1 機（定期取得の JSON。CORS なし: ブラウザは直接読めず、MIKAGE が中継）。 */
function pollServer(): Promise<number> {
  const s = createServer((req, res) => {
    if (req.url !== "/positions.json") return void res.writeHead(404).end();
    pollAsked++;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ aircraft: [{ hex: "86d4a1", flight: "JAL123", lat: 35.55, lon: 139.78, track: 270, gs: 250, seen: Date.now() / 1000 }] }));
  });
  feeds.push(s);
  return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as AddressInfo).port)));
}

/** 模擬サーバーの設定ファイルに movingFeeds を足したもの。 */
function config(): string {
  const out = join(tmp, "config.moving.jsonc");
  const moving = [
    { label: "船（SSE）", type: "sse", url: `http://127.0.0.1:${ssePort}/events` },
    { label: "航空機（定期）", type: "poll", url: `http://127.0.0.1:${pollPort}/positions.json`, interval: 2, kind: "aircraft", fields: { time: "seen" } },
  ];
  const code = `import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nc["movingFeeds"] = json.loads(sys.argv[3])\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), out, JSON.stringify(moving)], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(cfg: string): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", cfg], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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
const box = () => page.locator("section[data-kind=view]:has([data-part=moving])");

/** 船 1 隻の 1 時間の航跡（MarineCadastre の AIS の列、1 分ごと、北へ）。 */
function historyCsv(): string {
  const t0 = Date.UTC(2026, 11, 19, 0, 0, 0);
  const rows = ["MMSI,BaseDateTime,LAT,LON,SOG,COG,Heading,VesselName"];
  for (let i = 0; i <= 60; i++) rows.push(`431999999,${new Date(t0 + i * 60_000).toISOString().slice(0, 19)},${(34.9 + i * 0.002).toFixed(4)},139.9,7.2,0,0,"HISTORY, MARU"`);
  return rows.join("\n");
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-moving-"));
  ssePort = await sseServer();
  pollPort = await pollServer();
  const url = await start(config());
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  page.on("response", (r) => { if (r.url().includes("/mikage/view/moving/poll")) relayed.push(r.status()); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
}, 90_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
  for (const s of feeds) s.closeAllConnections?.(), s.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("移動体（AIS・ADS-B）", () => {
  it("パネルを追加 ▸ 表示 ▸ 移動体: SSE の船はブラウザから直接、CORS のない定期取得の航空機は MIKAGE が中継", async () => {
    await page.click("#dashAddPanel");
    await page.click("#addView-moving");
    const ship = box().locator(".movingFeed[data-feed='船（SSE）']");
    const plane = box().locator(".movingFeed[data-feed='航空機（定期）']");
    await expect.poll(() => ship.getAttribute("data-status"), { timeout: 30_000 }).toBe("open");
    await expect.poll(() => plane.getAttribute("data-status"), { timeout: 30_000 }).toBe("open");
    expect(await plane.textContent()).toContain("MIKAGE が中継");
    expect(await ship.textContent()).not.toContain("MIKAGE が中継");
    // 船 2 隻と航空機 1 機（ライブ）
    await expect.poll(async () => (await box().locator(".movingCount").textContent()) ?? "", { timeout: 30_000 }).toBe("3 件・ライブ");
    expect(relayed.length).toBeGreaterThan(0);
    expect(relayed.every((s) => s === 200)).toBe(true);
    // 凡例（船舶・航空機の記号）と、地図に何か描いてある
    expect(await box().locator(".movingLegend").textContent()).toContain("航空機");
    expect(await box().locator(".movingLegend img").count()).toBe(2);
  });

  it("記号に重ねると名前・種類・速度・向き（ツールチップ）", async () => {
    // 船舶の色（#1971c2）の画素を地図の絵から探して、その上へ（船は動くので、外れたら探し直す）
    const find = () => page.evaluate(() => {
      for (const c of document.querySelectorAll<HTMLCanvasElement>("section[data-kind=view]:has([data-part=moving]) .ol-layer canvas")) {
        if (!c.width || !c.height) continue;
        const d = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
        if (!d) continue;
        const r = c.getBoundingClientRect();
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] > 200 && Math.abs(d[i] - 0x19) + Math.abs(d[i + 1] - 0x71) + Math.abs(d[i + 2] - 0xc2) < 30) {
            const px = (i / 4) % c.width;
            const py = Math.floor(i / 4 / c.width);
            return { x: r.left + (px * r.width) / c.width, y: r.top + (py * r.height) / c.height };
          }
        }
      }
      return null;
    });
    await expect.poll(async () => {
      const at = await find();
      if (!at) return 0;
      await page.mouse.move(at.x + 2, at.y + 3);
      await page.waitForTimeout(100);
      return box().locator(".movingTip").count();
    }, { timeout: 15_000, interval: 300 }).toBe(1);
    const tip = (await box().locator(".movingTip").textContent()) ?? "";
    expect(tip).toMatch(/MIKAGE MARU|SKYWATCH/);
    expect(tip).toMatch(/速度 \d/);
    expect(tip).toMatch(/向き \d+°/);
    expect(tip).toContain("船（SSE）");
    await page.mouse.move(0, 0);
  });

  it("履歴ファイル（CSV）を開くと時刻を送れる（時刻の位置・ライブに戻す）", async () => {
    await box().locator("input[aria-label='履歴ファイル']").setInputFiles({ name: "ais-2026-12-19.csv", mimeType: "text/csv", buffer: Buffer.from(historyCsv()) });
    const file = box().locator(".movingHistory[data-file='ais-2026-12-19.csv']");
    await file.waitFor({ timeout: 30_000 });
    const range = box().locator("input[aria-label='時刻']");
    await range.waitFor();
    // 履歴の 30 分目へ（2026-12-19 00:30 UTC = 日本時間 09:30）
    const t = Date.UTC(2026, 11, 19, 0, 30, 0);
    await range.evaluate((el, v) => {
      const input = el as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, String(v));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, t);
    // その時刻にいたのは履歴の船だけ（ライブの船・航空機はまだいない）
    await expect.poll(async () => (await box().locator(".movingCount").textContent()) ?? "").toBe("1 件・2026-12-19 09:30:00 の位置");
    await box().locator("#movingLive").click();
    await expect.poll(async () => (await box().locator(".movingCount").textContent()) ?? "").toBe("4 件・ライブ");
    // 閉じると消える
    await file.getByRole("button", { name: "ais-2026-12-19.csv を閉じる" }).click();
    await expect.poll(async () => (await box().locator(".movingCount").textContent()) ?? "").toBe("3 件・ライブ");
  });

  it("再生: ライブの報告が続いていても進む。履歴を終わりまで見たあとは、はじめから", async () => {
    const count = async () => (await box().locator(".movingCount").textContent()) ?? "";
    const checks = box().locator(".movingFeed").getByRole("checkbox");
    await box().locator("select[aria-label=再生の速さ]").selectOption("1");
    await box().getByRole("button", { name: "再生" }).click();
    await expect.poll(count).toContain("の位置");
    const first = await count();
    await expect.poll(count, { timeout: 10_000 }).not.toBe(first);
    await box().locator("#movingLive").click();
    // フィードを切って履歴だけ: 1 時間分を ×600 で終わりまで
    for (const c of await checks.all()) await c.click();
    await box().locator("input[aria-label='履歴ファイル']").setInputFiles({ name: "again.csv", mimeType: "text/csv", buffer: Buffer.from(historyCsv()) });
    await box().locator(".movingHistory[data-file='again.csv']").waitFor({ timeout: 30_000 });
    await box().locator("select[aria-label=再生の速さ]").selectOption("600");
    await box().getByRole("button", { name: "再生" }).click();
    await expect.poll(count, { timeout: 20_000 }).toContain("2026-12-19 10:00:00 の位置");
    await box().getByRole("button", { name: "再生" }).click();
    await expect.poll(count).toMatch(/2026-12-19 09:\d\d:00 の位置/);
    // 閉じると時刻も戻る
    await box().getByRole("button", { name: "again.csv を閉じる" }).click();
    await expect.poll(count).toBe("0 件");
    for (const c of await checks.all()) await c.click();
    await expect.poll(count, { timeout: 30_000 }).toBe("3 件・ライブ");
  });

  it("つなぐフィードを外すと切る・使えないファイルは理由", async () => {
    await box().locator(".movingFeed[data-feed='船（SSE）']").getByRole("checkbox").click();
    await expect.poll(async () => (await box().locator(".movingCount").textContent()) ?? "").toBe("1 件・ライブ");
    await box().locator(".movingFeed[data-feed='船（SSE）']").getByRole("checkbox").click();
    await expect.poll(async () => (await box().locator(".movingCount").textContent()) ?? "", { timeout: 30_000 }).toBe("3 件・ライブ");
    await box().locator("input[aria-label='履歴ファイル']").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("<html>") });
    await expect.poll(async () => (await box().textContent()) ?? "").toContain("bad.json: CSV か GeoJSON・JSON として読み込み不可");
  });

  it("書き込みなし・エラーなし（CORS で直接読めなかった 1 回のほか）", () => {
    expect(pollAsked).toBeGreaterThan(0);
    expect(writes).toEqual([]);
    const cors = (e: string) => e.includes(`127.0.0.1:${pollPort}`) || /CORS|net::ERR_FAILED/.test(e);
    expect(errors.filter((e) => !cors(e))).toEqual([]);
  });
});
