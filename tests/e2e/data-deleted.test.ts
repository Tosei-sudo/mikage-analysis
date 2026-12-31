// 画面「データ管理」の「削除データの復元」を、本物の窓口（QGIS_SKYWATCH の analysis_server）で通す: 一覧 → 絞り込み → 中身 → 選んで復元。
// 模擬サーバーのデータはほかの e2e と共有なので、はじめの行を覚えておき、最後に戻す。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const REST = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services`;
const RECORDS = "Observations/FeatureServer/0";
const AREAS = "Observations/FeatureServer/2";
const TABLES = [RECORDS, AREAS];
const HOUR = 3_600_000;
const NOW = Date.now();

type Row = Record<string, string | number | null>;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
const refused: string[] = [];
const had = new Map<string, Row[]>();

async function rows(layer: string, where = "1=1"): Promise<Row[]> {
  const r = await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&returnGeometry=false&f=json`);
  return ((await r.json()) as { features: { attributes: Row }[] }).features.map((f) => f.attributes);
}
async function send(layer: string, op: string, body: Record<string, string>): Promise<void> {
  const answer = (await (await fetch(`${REST}/${layer}/${op}`, { method: "POST", body: new URLSearchParams({ ...body, f: "json" }) })).json()) as Record<string, { success: boolean }[]>;
  expect(Object.values(answer).flat().every((x) => x.success)).toBe(true);
}
const features = (list: Row[], at?: object) => ({ features: JSON.stringify(list.map((attributes) => ({ attributes, ...(at ? { geometry: at } : {}) }))) });
/** hours 時間前に by が削除した。 */
const gone = (hours: number, by: string): Row => ({ DELETED_AT: NOW - hours * HOUR, UPDATED_AT: NOW - hours * HOUR, UPDATED_USER: by, UPDATED_DATE: NOW - hours * HOUR });
const record = (id: string, more: Row = {}): Row => ({
  OBS_ID: `e2e-del-${id}`, IMAGE_ID: `E2E-${id}`, IMAGE_NAME: `E2E-${id}.tif`, IMAGE_TIME: NOW - 400 * HOUR, OBJECT_ID: `e2e-del-${id}`, OBJECT_NAME: "貨物船", KIND: "船舶 > 貨物船", PRESENT: 1, ACTIVITY: "停泊",
  OBSERVER: "山田", CREATED_AT: NOW - 300 * HOUR, UPDATED_AT: NOW - 300 * HOUR, ...more,
});
/** まだ削除されている記録・範囲。 */
const still = async () => (await Promise.all([rows(RECORDS, "OBS_ID LIKE 'e2e-del-%' AND DELETED_AT IS NOT NULL"), rows(AREAS, "AREA_ID LIKE 'e2e-del-%' AND DELETED_AT IS NOT NULL")]))
  .flat().map((r) => String(r.OBS_ID ?? r.AREA_ID).slice(8)).sort();

beforeAll(async () => {
  for (const t of TABLES) had.set(t, await rows(t));
  await send(RECORDS, "addFeatures", features([
    record("a1", { OBJECT_NAME: "第八丸", ...gone(20, "sato") }), record("a2", { OBJECT_NAME: "第九丸", ...gone(20, "sato") }), record("a3", gone(20, "sato")),
    // a3 は、同じ画像に同じ対象物を記録し直した
    record("again", { OBJECT_ID: "e2e-del-a3", IMAGE_ID: "E2E-a3", CREATED_AT: NOW - HOUR }),
    record("cloud", { IMAGE_ID: "E2E-c", IMAGE_NAME: "E2E-c.tif", PRESENT: null, UNSEEN_REASON: "雲", ACTIVITY: "", ...gone(5, "suzuki") }),
    record("old", { OBJECT_NAME: "古い丸", CREATED_AT: NOW - 100 * 24 * HOUR, ...gone(24 * 60, "sato") }),
  ], { x: 139.7, y: 35.4, spatialReference: { wkid: 4326 } }));
  const ring = [[139.6, 35.3], [139.8, 35.3], [139.8, 35.5], [139.6, 35.5], [139.6, 35.3]];
  await send(AREAS, "addFeatures", features([
    { AREA_ID: "e2e-del-area", IMAGE_ID: "E2E-c", IMAGE_NAME: "E2E-c.tif", IMAGE_TIME: NOW - 400 * HOUR, UNSEEN_REASON: "雲", OBSERVER: "山田", CREATED_AT: NOW - 300 * HOUR, ...gone(5, "suzuki"), DELETED_AT: NOW - 5 * HOUR - 2000 },
  ], { rings: [ring], spatialReference: { wkid: 4326 } }));
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, USERNAME: "root" } });
  const base = await new Promise<string>((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (b: Buffer) => { out += b.toString(); const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(out); if (m) ok(m[0]); });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  page.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/data_manage/")) void r.text().then((t) => refused.push(`${r.url().split("/").at(-1)} ${t}`)); });
  await page.goto(`${base}#data-manage/deleted`);
  await page.locator("#manageRoot").waitFor({ timeout: 60_000 });
}, 120_000);
afterAll(async () => {
  server?.kill();
  await browser?.close();
  for (const [t, before] of had) {
    const now = await rows(t);
    const ids = new Set(before.map((r) => r.OBJECTID));
    const more = now.filter((r) => !ids.has(r.OBJECTID)).map((r) => r.OBJECTID);
    if (more.length) await send(t, "deleteFeatures", { objectIds: more.join(",") });
  }
});

async function shoot(name: string): Promise<void> {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `data-deleted-${name}.png`) });
}
const list = () => page.getByRole("region", { name: "削除の一覧" });
const lines = () => list().locator(".deletedRow");
const pane = () => page.getByRole("region", { name: "削除の内容" });
const button = () => page.locator("#btnRestore:enabled");

describe("削除データの復元", () => {
  it("「削除」1 回が 1 行。新しい順で、不可範囲は一緒に消えた記録も入る。期間の外は出ない", async () => {
    await expect.poll(() => lines().count()).toBe(2);
    expect(await lines().nth(0).innerText()).toMatch(/不可範囲[\s\S]*雲[\s\S]*E2E-c\.tif[\s\S]*suzuki[\s\S]*2 件/);
    expect(await lines().nth(1).innerText()).toMatch(/観測記録[\s\S]*第八丸・第九丸[\s\S]*画像 3 枚[\s\S]*sato[\s\S]*3 件/);
    await page.getByRole("combobox", { name: "期間" }).selectOption("90");
    await expect.poll(() => lines().count()).toBe(3);
  });

  it("名前・種類・削除した人で絞る", async () => {
    await page.getByRole("searchbox", { name: "削除データの検索" }).fill("第九");
    await expect.poll(() => lines().count()).toBe(1);
    await page.keyboard.press("Escape");
    await page.getByRole("combobox", { name: "種類" }).selectOption("unseen");
    await expect.poll(() => lines().count()).toBe(1);
    await page.getByRole("combobox", { name: "種類" }).selectOption("");
    const who = page.getByRole("combobox", { name: "削除した人" });
    await who.selectOption({ index: 1 });
    expect(await lines().count()).toBe(2);
    await who.selectOption({ index: 0 });
    expect(await lines().count()).toBe(3);
  });

  it("開くと、復元できるものを全部選んである。記録し直したものは選べず、理由が出る", async () => {
    await lines().nth(1).getByRole("button").click();
    await pane().getByText("第八丸", { exact: true }).waitFor();
    expect(await pane().locator(".goneRow").count()).toBe(3);
    expect(await button().innerText()).toBe("2 件を復元する");
    await pane().getByText("復元不可: 削除のあとに、同じ画像へ同じ対象物を記録し直してある").waitFor();
    expect(await pane().getByRole("checkbox", { name: "貨物船 E2E-a3.tif" }).isDisabled()).toBe(true);
    await shoot("record");
  });

  it("選んだものだけを復元する。残りは一覧に残る", async () => {
    await pane().getByRole("checkbox", { name: "第九丸 E2E-a2.tif" }).click();
    expect(await button().innerText()).toBe("1 件を復元する");
    await button().click();
    await pane().getByText("第八丸 の 1 件を復元した").waitFor();
    expect(await still()).toEqual(["a2", "a3", "area", "cloud", "old"]);
    expect((await rows(RECORDS, "OBS_ID = 'e2e-del-a1'"))[0]).toMatchObject({ OBJECT_NAME: "第八丸", KIND: "船舶 > 貨物船", ACTIVITY: "停泊", DELETED_AT: null });
    await expect.poll(() => lines().nth(1).innerText()).toMatch(/2 件/);
    await expect.poll(() => pane().locator(".goneRow").count()).toBe(2);
    // 外したものは、外したまま
    await pane().locator("#btnRestore:disabled").waitFor();
    expect(await pane().getByRole("checkbox", { name: "第九丸 E2E-a2.tif" }).isChecked()).toBe(false);
    await shoot("done");
  });

  it("不可範囲は、一緒に消えた「不可」の記録ごと戻る。済んだ行は一覧から消える", async () => {
    await lines().nth(0).getByRole("button").click();
    await pane().getByText("1 件と記録 1 件").waitFor();
    await expect.poll(() => pane().locator(".goneRow").count()).toBe(2);
    await shoot("area");
    await button().click();
    await pane().getByText("不可範囲・貨物船 の 2 件を復元した").waitFor();
    await expect.poll(() => lines().count()).toBe(2);
    expect(await still()).toEqual(["a2", "a3", "old"]);
  });

  it("ほかの人が先に復元していれば、書かずに知らせる", async () => {
    await lines().nth(1).getByRole("button").click();
    await pane().getByText("古い丸", { exact: true }).last().waitFor();
    await button().waitFor();
    const [old] = await rows(RECORDS, "OBS_ID = 'e2e-del-old'");
    await send(RECORDS, "updateFeatures", features([{ OBJECTID: old.OBJECTID, DELETED_AT: null }]));
    await button().click();
    await pane().getByText("古い丸 は復元していない").waitFor();
    await pane().getByText("復元済み（ほかの人が先に復元）").waitFor();
    await expect.poll(() => lines().count()).toBe(1);
  });

  it("左の並びとアドレス。このページは ArcGIS に書かない。断られた頼み・ページの誤りなし", async () => {
    const side = page.getByRole("navigation", { name: "データ管理の画面" });
    await side.getByRole("button", { name: "変更の記録" }).click();
    await side.getByRole("button", { name: "削除データの復元" }).click();
    expect(new URL(page.url()).hash).toBe("#data-manage/deleted");
    expect({ writes, refused, errors }).toEqual({ writes: [], refused: [], errors: [] });
  });
});
