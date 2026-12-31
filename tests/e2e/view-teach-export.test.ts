// 表示の部品「AI教師データの書き出し」とテンプレート（2026-12-26）: MIKAGE の表示の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE
// なしで立てたもの）が、模擬サーバーの観測記録と画像の GeoTIFF から画像ごとの GeoJSON を作り、ページが ZIP にまとめて保存する。
// 分類体系・衛星のツリーで画像の一覧が絞られ、絞り込みを変えても選んだ画像は残る。ArcGIS へ書かない。MIKAGE の Python に GDAL が要る。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import JSZip from "jszip";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const GDAL = spawnSync(PYTHON, ["-c", "from osgeo import gdal"], { encoding: "utf-8" }).status === 0;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
const asked: { images: string[]; kinds: string[]; measuredOnly: boolean }[] = [];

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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };
type Answer = { columns: string[]; rows: unknown[][] };
type R = Record<string, { state: string; error?: string; answer?: Answer; base?: Answer }>;
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const choose = async (panel: string, list: string[]) => {
  await page.evaluate(([id, v]) => {
    const d = (window as unknown as Win).__analysis.dash;
    d.setSelector((d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === id)!, { list: v });
  }, [panel, list] as const);
  await settled();
};

const box = () => page.locator("section[data-panel=t3] [data-part=teach_export]");
const listed = () => box().locator(".teachImage").evaluateAll((xs) => xs.map((x) => (x as HTMLElement).dataset.image!));
/** データの行（列の名前で）。 */
async function records(): Promise<Record<string, unknown>[]> {
  const { t3 } = await results();
  const a = t3.base ?? t3.answer!;
  return a.rows.map((x) => Object.fromEntries(a.columns.map((c, i) => [c, x[i]])));
}
type Feature = { type: string; geometry: { type: string } | null; properties: Record<string, unknown> };
async function saved(): Promise<Map<string, { features: Feature[] }>> {
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), box().locator(".teachSave").click()]);
  const zip = await JSZip.loadAsync(readFileSync(await file.path()));
  const out = new Map<string, { features: Feature[] }>();
  for (const f of Object.values(zip.files)) out.set(f.name, JSON.parse(await f.async("string")));
  return out;
}

let all: Record<string, unknown>[] = [];

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    if (/\/mikage\/view\/teach_export\/boxes$/.test(r.url())) asked.push(JSON.parse(r.postData() ?? "{}"));
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashTemplates");
  await page.click(".dashTemplate[data-template=teachData]");
  await page.waitForSelector("section[data-panel=t3]", { timeout: 60_000 });
  await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).every((x) => x.state !== "running"), null, { timeout: 60_000 });
  await settled();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe.skipIf(!GDAL)("AI教師データの書き出し", () => {
  it("テンプレートのどのパネルも問えて、一覧は記録のある画像（ツリーで絞ると、合う記録のある画像だけ）", async () => {
    const r = await results();
    expect(Object.entries(r).filter(([, x]) => x.error).map(([k, x]) => `${k}: ${x.error}`)).toEqual([]);
    all = await records();
    const images = new Set(all.map((x) => String(x.IMAGE_ID)));
    await expect.poll(async () => (await listed()).sort()).toEqual([...images].sort());
    // 分類のツリー: 記録の少ない大分類で
    const top = (x: Record<string, unknown>) => String(x.KIND ?? "").split(" > ")[0];
    const kind = [...new Set(all.map(top))].filter(Boolean).sort((a, b) => all.filter((x) => top(x) === a).length - all.filter((x) => top(x) === b).length)[0];
    await choose("t1", [kind]);
    await expect.poll(async () => (await listed()).sort()).toEqual([...new Set(all.filter((x) => top(x) === kind).map((x) => String(x.IMAGE_ID)))].sort());
    expect(await box().locator("th").allInnerTexts()).toContain("該当");
    await choose("t1", []);
  });

  it("すべて選んで ZIP で保存: 画像ごとに GeoJSON 1 つ、中身はその画像の記録すべて（種別で絞っていても）", async () => {
    const ids = await listed();
    const first = String(all.find((x) => x.PRESENT === 1)!.KIND).split(" > ")[0];
    await choose("t1", [first]);
    await box().getByLabel("一覧の画像をすべて選択").click();
    const some = await listed();
    await choose("t1", []);
    // 絞り込みを外しても、選んだ画像はそのまま
    expect(await box().locator(".teachSave").innerText()).toContain(`${some.length} 枚`);
    if (some.length < ids.length) await box().getByLabel("一覧の画像をすべて選択").click();
    asked.length = 0;
    const zip = await saved();
    expect(asked.flatMap((x) => x.images).sort()).toEqual([...ids].sort());
    expect(asked.every((x) => !x.kinds.length && !x.measuredOnly)).toBe(true);
    await box().locator(".teachDone").waitFor();
    const told = await box().locator(".teachDone").innerText();
    expect(told).toContain(`画像 ${zip.size} 枚`);
    expect(zip.size + (await box().locator(".teachDone").innerText().then((t) => Number(/書き出しに失敗した画像 (\d+) 枚/.exec(t)?.[1] ?? 0)))).toBe(ids.length);
    for (const [name, x] of zip) {
      expect(name).toMatch(/\.geojson$/);
      for (const f of x.features) expect(f.geometry?.type).toBe("Polygon");
    }
    const there = all.filter((x) => x.PRESENT === 1 && !x.UNSEEN_REASON);
    const got = [...zip.values()].reduce((k, x) => k + x.features.length, 0);
    expect(got).toBeGreaterThan(0);
    expect(got).toBeLessThanOrEqual(there.length);
    expect(told).toContain(`記録 ${got} 件`);
  });

  it("書く種別を 1 つにすると、その種別だけを頼む。行を押すとその画像を選ぶ", async () => {
    await box().getByRole("button", { name: "選択を解除" }).click();
    expect(await box().locator(".teachSave").isDisabled()).toBe(true);
    const id = (await listed())[0];
    await box().locator(`.teachImage[data-image="${id}"] [role=checkbox]`).click();
    const select = box().getByLabel("書き出す種別");
    const kind = await select.locator("option").nth(1).getAttribute("value");
    await select.selectOption(kind!);
    asked.length = 0;
    await saved();
    expect(asked).toEqual([{ images: [id], kinds: [kind], measuredOnly: false }]);
    await box().locator(`.teachImage[data-image="${id}"] td:nth-child(2)`).click();
    await settled();
    const sel = await page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as { panel: string; dims: string[]; tuples: unknown[][] }[]);
    expect(sel.map((x) => [x.panel, x.dims, x.tuples])).toEqual([["t3", ["IMAGE_ID"], [[id]]]]);
  });

  it("ArcGIS へ書かず、ページの誤りもない", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
