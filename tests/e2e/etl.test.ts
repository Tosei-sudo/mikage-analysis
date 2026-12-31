// 空間 ETL のタブ: MIKAGE の小さな Web サーバー（QGIS_SKYWATCH の analysis_server）を --etl-fake で立てる（ArcGIS Pro の代わりに
// 模擬の ArcPy。どの接続にも TBL_OBSERVATION・TBL_AREA・TBL_KIND・TBL_OUT がある）。公開はポータルと PublishingTools の模擬
// （./etl-portal.ts）へページから直接送る。公開を押すまで ArcGIS に書き込みを送らないこと、上書きは .sd の Replacement で行うことを見る。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { GROUPS, startPortal, type PortalMock } from "./etl-portal";
import { inMenu } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const PORTAL_PORT = Number(process.env.ETL_PORTAL_PORT || 8793);
let browser: Browser;
let page: Page;
let server: ChildProcess;
let portal: PortalMock;
let tmp = "";
const errors: string[] = [];
/** 出た確かめ（confirm）の文。どれも「はい」で答える。 */
const asked: string[] = [];

/** 直近の観測に地域と種類を付けて SDE に入れ替え、CSV でも返す組み立て（9 部品・実行時の値 2 つ）。 */
const SAMPLE = {
  format: "mikage-spatial-etl", version: 1, name: "Weekly obs areas", description: "直近の観測に地域と種類を付けて書く",
  params: [
    { name: "基準日時", type: "date", default: "2026-12-20 09:00:00", key: "base_time" },
    { name: "日数", type: "number", default: 7, key: "days" },
  ],
  nodes: [
    { id: "obs", kind: "read", label: "観測記録", source: { type: "sde", connection: "本番", name: "TBL_OBSERVATION" }, pos: { x: 40, y: 40 } },
    { id: "recent", kind: "filter", label: "直近", inputs: { in: "obs" }, where: "OBSERVED_AT >= {基準日時-日数d}", pos: { x: 380, y: 40 } },
    { id: "uniq", kind: "dedupe", inputs: { in: "recent" }, fields: ["OBS_ID"], pos: { x: 720, y: 40 } },
    { id: "area", kind: "read", label: "地域", source: { type: "sde", connection: "本番", name: "TBL_AREA" }, pos: { x: 380, y: 220 } },
    { id: "sj", kind: "spatialjoin", label: "地域を付ける", inputs: { target: "uniq", join: "area" }, relation: "within", mode: "one", keepAll: true, fields: [{ name: "AREA_NAME" }], count: true, pos: { x: 1060, y: 110 } },
    { id: "kinds", kind: "read", label: "種類", source: { type: "sde", connection: "本番", name: "TBL_KIND" }, pos: { x: 1060, y: 330 } },
    { id: "jn", kind: "join", label: "種類の名前", inputs: { target: "sj", join: "kinds" }, targetKey: "KIND", joinKey: "KIND", fields: [{ name: "KIND_NAME" }], mode: "one", keepAll: true, pos: { x: 1400, y: 180 } },
    { id: "out", kind: "write", label: "SDE に入れ替え", inputs: { in: "jn" }, target: { type: "sde", connection: "本番", name: "TBL_OUT" }, mode: "replace", pos: { x: 1740, y: 90 } },
    { id: "res", kind: "write", label: "CSV で返す", inputs: { in: "jn" }, target: { type: "result", format: "csv" }, pos: { x: 1740, y: 290 } },
  ],
};

/** 模擬サーバーの設定ファイルに spatialEtl（模擬の Python・接続 本番・共有フォルダ・公開先のポータル）を足したもの。 */
function etlConfig(mockConfig: string): string {
  const out = join(tmp, "config.etl.json");
  const files = join(tmp, "files");
  mkdirSync(join(files, "港湾"), { recursive: true });
  writeFileSync(join(files, "港湾", "港湾一覧.csv"), "PORT,LON,LAT\n横須賀,139.67,35.28\n");
  const etl = { python: "C:\\fake\\python.exe", connections: { 本番: "C:/gis/owner.sde" }, folders: { 共有: files }, portal: `http://127.0.0.1:${PORTAL_PORT}/portal` };
  const code = `import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nc["spatialEtl"] = json.loads(sys.argv[3])\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, mockConfig, out, JSON.stringify(etl)], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(config: string): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", config, "--etl-fake"], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Etl = {
  pipeline: { value: typeof SAMPLE };
  tryPassed: { value: boolean };
  lastTry: { value: { answer: { ok: boolean; nodes: Record<string, { count?: number }> } } | null };
  places: { value: { ready: boolean } | null };
  open(text: string): void;
};
type Win = { __analysis: { etl: Etl } };
const etl = <T,>(f: (e: Etl) => T) => page.evaluate(`(${f.toString()})(window.__analysis.etl)`) as Promise<T>;
const bar = () => page.getByRole("toolbar", { name: "空間 ETL" });
const dialog = () => page.getByRole("dialog");

/** 「開く…」でファイルを選ぶ。 */
async function openSample(p: unknown = SAMPLE): Promise<void> {
  const file = join(tmp, "sample.etl.json");
  writeFileSync(file, JSON.stringify(p));
  await page.getByLabel("組み立てのファイル").setInputFiles(file);
  await expect.poll(() => etl((e) => e.pipeline.value.nodes.length)).toBe((p as typeof SAMPLE).nodes.length);
}

/** 試し実行して、新しい答えが来るまで待つ。 */
async function tryRun(): Promise<void> {
  const stamp = () => ((window as unknown as Win).__analysis.etl.lastTry.value as { at?: Date } | null)?.at?.getTime() ?? 0;
  const before = await page.evaluate(stamp);
  await bar().getByRole("button", { name: "試し実行" }).click();
  await page.waitForFunction(`(${stamp.toString()})() !== ${before}`, null, { timeout: 60_000 });
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "etl-e2e-"));
  portal = await startPortal(PORTAL_PORT);
  const url = await start(etlConfig(inject("config")));
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true });
  page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => {
    asked.push(d.message());
    void d.accept();
  });
  await page.goto(`${url}#etl`);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.etl?.places.value?.ready === true, null, { timeout: 30_000 });
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
  await portal?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("空間 ETL", () => {
  it("MIKAGE から開くとメニューに出て、ArcGIS Pro と公開先が分かる", async () => {
    await expect.poll(() => inMenu(page, () => page.isVisible("#viewEtl"))).toBe(true);
    await expect.poll(() => bar().innerText()).toContain("ArcGIS Pro: 使用可");
    await expect.poll(() => bar().innerText()).toContain(`127.0.0.1:${PORTAL_PORT}/portal`);
    await expect.poll(() => bar().getByRole("button", { name: /Web ツールとして公開/ }).isDisabled()).toBe(true);
  });

  it("棚から部品を置き、口から口へ線を引く", async () => {
    await page.getByRole("navigation", { name: "部品の一覧" }).locator('[data-shelf="read-mikage"]').dragTo(page.getByLabel("組み立て図"), { targetPosition: { x: 200, y: 160 } });
    await page.getByRole("navigation", { name: "部品の一覧" }).locator('[data-shelf="filter"]').click();
    const nodes = await etl((e) => e.pipeline.value.nodes.map((n) => ({ id: n.id, kind: n.kind })));
    expect(nodes.map((n) => n.kind)).toEqual(["read", "filter"]);
    // 読むの右の口 → 絞り込みの左の口
    const from = page.locator(`[data-id="${nodes[0].id}"] .react-flow__handle-right`);
    const to = page.locator(`[data-id="${nodes[1].id}"] .react-flow__handle-left`);
    const a = (await from.boundingBox())!;
    const b = (await to.boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => etl((e) => (e.pipeline.value.nodes[1] as { inputs?: Record<string, string> }).inputs?.in ?? "")).toBe(nodes[0].id);
    // 読むの設定: MIKAGE の表を選ぶ前は直すところに出る
    await page.locator(`[data-node="${nodes[0].id}"]`).click();
    await expect.poll(() => page.getByRole("complementary", { name: "設定" }).innerText()).toContain("接続（.sde）");
  });

  it("試し実行: 部品ごとの件数・表・地図・書く見込み（書き込みなし）", async () => {
    await openSample();
    expect(asked).toEqual(["未保存の変更あり。破棄して開く？"]);
    await tryRun();
    expect(await etl((e) => e.lastTry.value!.answer.ok)).toBe(true);
    const counts = await etl((e) => Object.fromEntries(Object.entries(e.lastTry.value!.answer.nodes).map(([k, v]) => [k, v.count])));
    expect(counts).toMatchObject({ obs: 6, recent: 5, uniq: 4, area: 2, sj: 4, kinds: 3, jn: 4, out: 4, res: 4 });
    await expect.poll(() => page.locator('[data-node="uniq"]').getByLabel("件数").innerText()).toBe("4");
    // 空間結合の結果: 地域の名前が付いた 4 行
    await page.locator('[data-node="sj"]').click();
    const results = page.getByRole("tablist", { name: "結果の表示方法" });
    await expect.poll(() => results.getByRole("tab", { name: /表/ }).innerText()).toBe("表（地域を付ける）");
    await expect.poll(() => page.getByRole("table").last().locator("tbody tr").count()).toBe(4);
    await expect.poll(() => page.getByRole("table").last().innerText()).toContain("AREA_NAME");
    await results.getByRole("tab", { name: "地図" }).click();
    await page.locator(".ol-viewport canvas").last().waitFor();
    // 書く部品: 書く見込みだけ
    await page.locator('[data-node="out"]').click();
    await results.getByRole("tab", { name: /表/ }).click();
    await page.getByText("書き出しの見込み: 4 行・中身を入れ替える（試し実行のため、書き出しなし）").waitFor();
    // ここまで ArcGIS へは何も書いていない
    expect(portal.writes).toEqual([]);
    await expect.poll(() => bar().getByRole("button", { name: /Web ツールとして公開/ }).isEnabled()).toBe(true);
  });

  it("組み立てを直すと、試し直すまで公開できない", async () => {
    await page.locator('[data-node="recent"]').click();
    const where = page.getByRole("complementary", { name: "設定" }).getByRole("textbox", { name: "条件", exact: true });
    await where.fill("OBSERVED_AT >= {基準日時-日数d} AND COUNT_N > 1");
    await where.press("Tab");
    await expect.poll(() => bar().getByRole("button", { name: /Web ツールとして公開/ }).isDisabled()).toBe(true);
    await tryRun();
    expect(await etl((e) => e.lastTry.value!.answer.nodes.recent.count)).toBe(4);
    await expect.poll(() => bar().getByRole("button", { name: /Web ツールとして公開/ }).isEnabled()).toBe(true);
  });

  it("公開: .sd を上げて Web ツールにし、グループに共有する。呼び出し用の PowerShell も出す", async () => {
    await openSample();
    await tryRun();
    await bar().getByRole("button", { name: /Web ツールとして公開/ }).click();
    await expect.poll(() => dialog().innerText()).toContain("etl-fake でサインイン");
    await expect.poll(() => dialog().getByRole("textbox", { name: "Web ツールの名前" }).inputValue()).toBe("Weekly_obs_areas");
    await expect.poll(() => dialog().innerText()).toContain("試し実行: 9 部品とも成功");
    await expect.poll(() => dialog().innerText()).toContain("SDE に入れ替え: SDE の TBL_OUT に毎回「入れ替え」");
    for (const g of GROUPS) await expect.poll(() => dialog().innerText()).toContain(g.title);
    // 開いただけでは書かない
    expect(portal.writes).toEqual([]);
    await dialog().getByText("ETL 実行").click();
    await dialog().getByRole("button", { name: "公開", exact: true }).click();
    await dialog().getByRole("button", { name: "公開済み" }).waitFor({ timeout: 60_000 });
    const url = `http://127.0.0.1:${PORTAL_PORT}/server/rest/services/MIKAGE_ETL/Weekly_obs_areas/GPServer/Run`;
    await expect.poll(() => dialog().innerText()).toContain(url);
    expect(portal.writes.map((w) => w.what)).toEqual(["upload", "publish", "share"]);
    expect(portal.writes[0].detail.name).toBe("Weekly_obs_areas.sd");
    expect(portal.writes[1].detail).toMatchObject({ name: "Weekly_obs_areas", type: "New" });
    expect(portal.writes[2].detail.groups).toBe("g-etl");
    expect(portal.services.get("MIKAGE_ETL/Weekly_obs_areas")).toBe("New");
    // トークンは URL に載せない（POST の中身だけ）
    expect(portal.tokenInUrl).toBe(false);
    // タスク スケジューラ用の PowerShell（BOM つき）
    const [download] = await Promise.all([page.waitForEvent("download"), dialog().getByRole("button", { name: /スクリプトを保存/ }).click()]);
    expect(download.suggestedFilename()).toBe("run_etl_Weekly_obs_areas.ps1");
    const file = join(tmp, "run.ps1");
    await download.saveAs(file);
    const ps = readFileSync(file, "utf8");
    expect(ps.charCodeAt(0)).toBe(0xfeff);
    expect(ps).toContain(`$Tool = '${url}'`);
    expect(ps).toContain("[string]$base_time = '2026-12-20 09:00:00',");
    expect(ps).toContain("ConvertTo-EpochMs $base_time");
    expect(ps).toContain("$UseWindows = $true");
    expect(ps).toContain("/results/r1");
    await dialog().getByRole("button", { name: "閉じる" }).click();
  });

  it("同じ名前で公開し直すと上書き（11.3 は .sd の種類 Replacement）。グループは前の選びを使う", async () => {
    portal.writes.length = 0;
    await bar().getByRole("button", { name: /Web ツールとして公開/ }).click();
    await expect.poll(() => dialog().innerText()).toContain("同じ名前の Web ツールあり: 上書き");
    await expect.poll(() => dialog().getByRole("checkbox", { name: "ETL 実行" }).isChecked()).toBe(true);
    await dialog().getByRole("button", { name: /^(上書きで公開|公開)$/ }).click();
    await dialog().getByRole("button", { name: "公開済み" }).waitFor({ timeout: 60_000 });
    expect(portal.writes.map((w) => w.what)).toEqual(["upload", "publish", "share"]);
    expect(portal.writes[1].detail).toMatchObject({ name: "Weekly_obs_areas", type: "Replacement" });
    expect(portal.services.get("MIKAGE_ETL/Weekly_obs_areas")).toBe("Replacement");
    await dialog().getByRole("button", { name: "閉じる" }).click();
  });

  it("ページのエラーなし", () => {
    expect(errors).toEqual([]);
  });
});
