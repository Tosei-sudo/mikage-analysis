// 明暗: 開いている間にパソコンの明暗が変わったら、グラフの文字・線（canvas）の色も変わる。ダッシュボードの「明るさ」を決めたときは、そちらのまま。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };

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

/** グラフの canvas に、明るいとき・暗いときの軸の文字の色（--muted-foreground）が何画素あるか。 */
const inks = () => page.evaluate(() => {
  const n = { light: 0, dark: 0 };
  for (const c of document.querySelectorAll<HTMLCanvasElement>("section[data-panel=c] canvas")) {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 200) continue;
      if (d[i] === 0x5d && d[i + 1] === 0x66 && d[i + 2] === 0x77) n.light++;
      if (d[i] === 0xb8 && d[i + 1] === 0xb8 && d[i + 2] === 0xb8) n.dark++;
    }
  }
  return n;
});
const theme = (t: string) => page.evaluate((t) => { (window as unknown as Win).__analysis.dash.setLayoutProps({ theme: t }); }, t);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1200, height: 800 }, colorScheme: "light" });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  const panel = {
    id: "c", kind: "chart", title: "種別ごと", x: 0, y: 0, w: 6, h: 4, lang: "sql", text: `SELECT KIND, COUNT(*) AS N FROM "観測" GROUP BY 1`, chart: { kind: "bar", x: "KIND", ys: ["N"], color: "" },
    map: [], number: null, body: "", script: "", pick: null, data: "観測", link: "filter", build: null,
  };
  await page.evaluate((p) => (window as unknown as Win).__analysis.dash.create([p], [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBJECTID", time: "-" }], []), panel);
  await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>).c?.state === "done", null, { timeout: 60_000 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("ダッシュボードの明暗", () => {
  it("パソコンの明暗が変わると、グラフの文字の色も変わる", async () => {
    await expect.poll(async () => (await inks()).light).toBeGreaterThan(0);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(async () => { const n = await inks(); return n.dark > 0 && n.light === 0; }).toBe(true);
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(async () => { const n = await inks(); return n.light > 0 && n.dark === 0; }).toBe(true);
  });

  it("「明るさ」を決めたときは、パソコンの明暗が変わってもそのまま", async () => {
    await theme("dark");
    await expect.poll(async () => { const n = await inks(); return n.dark > 0 && n.light === 0; }).toBe(true);
    await page.emulateMedia({ colorScheme: "dark" });
    await theme("light");
    await expect.poll(async () => { const n = await inks(); return n.light > 0 && n.dark === 0; }).toBe(true);
  });
});
