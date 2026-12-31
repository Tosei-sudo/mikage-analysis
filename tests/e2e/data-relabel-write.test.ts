// 画面「データ管理」の「記録の付け直し」を、本物の窓口（QGIS_SKYWATCH の analysis_server）で通す: 条件で探す → 選ぶ → 件数 → 付け直す → 元に戻す。活動は、SQL の結果から渡した記録で。
// 細かな画面の動きは data-relabel.test.ts（模擬の窓口）。模擬サーバーのデータはほかの e2e と共有なので、はじめの行を覚えておき、最後に戻す。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";
import { notARead } from "./reads";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const REST = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services`;
const RECORDS = "Observations/FeatureServer/0";
const CLASSES = "Observations/FeatureServer/1";
const MEMBERS = "Observations/FeatureServer/3";
const RULES = "Alerts/FeatureServer/0";
const TABLES = [RECORDS, CLASSES, MEMBERS, RULES, "DataChanges/FeatureServer/0", "DataChanges/FeatureServer/1"];
const FROM = "船舶 > 荷物船";
const T0 = 1_798_000_000_000;
const DAY = 86_400_000;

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
const PLACE = { x: 139.7, y: 35.4, spatialReference: { wkid: 4326 } };
/** 記録（id: 「対象物-番号」）。 */
const record = (id: string, more: Row = {}): Row => ({
  OBS_ID: `e2e-rl-${id}`, IMAGE_ID: "E2E", IMAGE_NAME: "E2E.tif", IMAGE_TIME: T0, OBJECT_ID: `e2e-rl-${id.split("-")[0]}`, OBJECT_NAME: "荷物船", KIND: FROM, CLASS_ID: "E2E-LOAD", PRESENT: 1, CREATED_AT: 1, UPDATED_AT: 1, ...more,
});
/** 今の記録の活動・種別。 */
const activities = async () => Object.fromEntries((await rows(RECORDS, "OBS_ID LIKE 'e2e-rl-%'")).map((r) => [String(r.OBS_ID).slice(7), r.ACTIVITY || ""]).sort());
const kinds = async () => Object.fromEntries((await rows(RECORDS, "OBS_ID LIKE 'e2e-rl-%'")).map((r) => [String(r.OBS_ID).slice(7), r.KIND]).sort());

beforeAll(async () => {
  for (const t of TABLES) had.set(t, await rows(t));
  await send(CLASSES, "addFeatures", features([{ PATH: FROM, CLASS_ID: "E2E-LOAD", ACTIVITIES: "停泊,沖待ち", SORT_ORDER: 90 }]));
  await send(MEMBERS, "addFeatures", features([{ MEMBER_ID: "E2E-MARU", CLASS_PATH: FROM, MEMBER_NAME: "第八荷物丸", SORT_ORDER: 0 }]));
  await send(RULES, "addFeatures", features([{ KIND: FROM, ACTIVITIES: "停泊", ACTIVE: 1 }]));
  await send(RECORDS, "addFeatures", features([
    record("big-1", { LENGTH_M: 280, ACTIVITY: "停泊" }), record("big-2", { IMAGE_TIME: T0 - 40 * DAY }), record("big-3", { IMAGE_TIME: T0 - 41 * DAY, DELETED_AT: 5 }),
    record("maru-1", { LENGTH_M: 250, OBJECT_NAME: "第八荷物丸", MEMBER_ID: "E2E-MARU" }), record("maru-2", { IMAGE_TIME: T0 - 9 * DAY, ACTIVITY: "沖待ち", OBJECT_NAME: "第八荷物丸", MEMBER_ID: "E2E-MARU" }),
    record("late-1", { LENGTH_M: 230 }), record("small-1", { LENGTH_M: 90 }),
  ], PLACE));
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
  await page.goto(`${base}#data-manage/relabel/E2E-LOAD`);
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
    const changed = before.filter((r) => JSON.stringify(now.find((x) => x.OBJECTID === r.OBJECTID)) !== JSON.stringify(r));
    if (changed.length) await send(t, "updateFeatures", features(changed));
  }
});

async function shoot(name: string): Promise<void> {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `data-relabel-write-${name}.png`) });
}
const list = () => page.getByRole("region", { name: /^(対象物|記録)の一覧$/ });
const pane = () => page.getByRole("region", { name: "付け直しの内容" });
const conds = () => page.getByRole("group", { name: "条件" });
const rest = () => pane().getByRole("checkbox", { name: /同じ対象物の、条件外の記録も付け直す/ });
const facts = (name: string) => page.locator(`dl[aria-label="${name}"] > div`).evaluateAll((all) => Object.fromEntries(all.map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent])));

describe("本物の窓口で付け直す", () => {
  it("分類と長さで探し、すべて選ぶ", async () => {
    await list().getByText("対象物 4 個").waitFor();
    await conds().getByRole("button", { name: "条件", exact: true }).click();
    await page.getByRole("menuitem", { name: "長さ", exact: true }).click();
    await page.getByRole("dialog").getByLabel("長さの下限（m）").fill("190");
    await list().getByText("対象物 3 個").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "表" }).click();
    const lines = list().locator(".thingRow");
    expect(await lines.count()).toBe(3);
    await lines.nth(0).click();
    await lines.nth(2).click({ modifiers: ["Shift"] });
    await list().getByText("3 個を選択中").waitFor();
  });

  it("選んだあとにほかの人が変えたものは、変えない。条件の外の記録は、外せば残す", async () => {
    const [late] = await rows(RECORDS, "OBS_ID = 'e2e-rl-late-1'");
    await send(RECORDS, "updateFeatures", features([{ OBJECTID: late.OBJECTID, KIND: "船舶", CLASS_ID: null, UPDATED_AT: Date.now() }]));
    await pane().getByRole("radio", { name: "新しい分類を作成" }).click();
    expect(await pane().getByRole("button", { name: "上の分類" }).innerText()).toBe("船舶");
    await pane().getByRole("textbox", { name: "新しい分類の名前" }).fill("箱形船");
    await expect.poll(() => facts("書き換えるデータ")).toEqual({ 対象物: "2 個", 観測記録: "5 件", 個体の登録: "1 個を「箱形船」へ移動", 新しい分類: "「箱形船」を作成" });
    await pane().getByText("条件に合わなくなった対象物 1 個は対象外（他の人が先に変更）").waitFor();
    await pane().getByText("移動する個体: 第八荷物丸").waitFor();
    await pane().getByText("新しい分類「箱形船」に、「荷物船」の活動（停泊・沖待ち）をコピー").waitFor();
    await pane().getByText("観測記録のうち 1 件は削除済み").waitFor();
    await pane().getByText(/^5 件のうち 3 件/).waitFor();
    await pane().getByText("通報の条件 1 件").waitFor();
    await shoot("ask");
    await rest().click();
    await pane().getByText("条件外の 2 件は変更なし。登録のある個体と、大分類が変わる対象物（1 個）の 1 件は付け直し").waitFor();
    expect(await facts("書き換えるデータ")).toMatchObject({ 観測記録: "3 件" });
    await rest().click();
    await expect.poll(() => facts("書き換えるデータ")).toMatchObject({ 観測記録: "5 件" });
  });

  it("付け直すと、分類・個体・記録が書き換わる", async () => {
    await pane().getByRole("textbox", { name: "理由" }).fill("荷物船から分けた");
    await page.locator("#btnRelabel:enabled").click();
    await pane().getByRole("heading", { name: "付け直しが完了" }).waitFor({ timeout: 30_000 });
    const to = "船舶 > 箱形船";
    expect(await kinds()).toEqual({ "big-1": to, "big-2": to, "big-3": to, "maru-1": to, "maru-2": to, "late-1": "船舶", "small-1": FROM });
    expect((await rows(CLASSES)).some((r) => r.PATH === to)).toBe(true);
    expect((await rows(MEMBERS, "MEMBER_ID = 'E2E-MARU'"))[0]).toMatchObject({ CLASS_PATH: to });
    expect(await facts("書き換えたデータ")).toMatchObject({ 対象物: "2 個", 観測記録: "5 件", 個体の登録: "1 個を「箱形船」へ移動" });
    await list().getByText("条件に合う").waitFor();
    await shoot("done");
  });

  it("元に戻すと、前の分類に戻る", async () => {
    await pane().getByRole("button", { name: "元に戻す…" }).click();
    await page.getByRole("dialog", { name: "分類の付け直しを元に戻す" }).getByRole("button", { name: "元に戻す", exact: true }).click();
    await pane().getByRole("heading", { name: "元に戻した" }).waitFor({ timeout: 30_000 });
    expect(await kinds()).toEqual({ "big-1": FROM, "big-2": FROM, "big-3": FROM, "maru-1": FROM, "maru-2": FROM, "late-1": "船舶", "small-1": FROM });
    expect((await rows(CLASSES)).some((r) => r.PATH === "船舶 > 箱形船")).toBe(false);
    await list().getByText("対象物 2 個").waitFor();
    await shoot("undone");
  });

  it("SQL の結果の記録だけを渡し、活動をまとめて付け直す。元に戻すと、記入なしだったものも戻る", async () => {
    const before = await activities();
    expect(before).toEqual({ "big-1": "停泊", "big-2": "", "big-3": "", "maru-1": "", "maru-2": "沖待ち", "late-1": "", "small-1": "" });
    await toView(page, "#viewSql");
    await page.fill(".editor textarea", "SELECT OBS_ID, ACTIVITY FROM TBL_OBSERVATION WHERE OBS_ID LIKE 'e2e-rl-big%' OR OBS_ID LIKE 'e2e-rl-maru%'");
    await page.click(".sqlBar button.primary");
    await page.locator("#btnRelabelRows").click({ timeout: 60_000 });
    await conds().getByRole("button", { name: "SQL の結果 5 件" }).waitFor();
    await list().getByText("対象物 2 個").waitFor();
    await list().getByText("渡した 5 件のうち 1 件は対象外（削除済み）").waitFor();
    await conds().getByRole("tab", { name: "活動" }).click();
    await list().getByText("記録 4 件", { exact: true }).waitFor();
    await page.getByRole("button", { name: "すべて選択" }).click();
    await pane().getByRole("button", { name: "付け直す先の活動" }).click();
    await page.getByRole("dialog").getByRole("option", { name: "沖待ち", exact: true }).click();
    await expect.poll(() => facts("書き換えるデータ")).toEqual({ 対象物: "2 個", 観測記録: "3 件" });
    await pane().getByText("既に「沖待ち」の記録 1 件は、変更なし").waitFor();
    // 「停泊」だけに当たる通報の条件
    await pane().getByText("通報の条件 1 件").waitFor();
    await shoot("word");
    await page.locator("#btnRelabel:enabled").click();
    await pane().getByRole("heading", { name: "付け直しが完了" }).waitFor({ timeout: 30_000 });
    expect(await activities()).toEqual({ ...before, "big-1": "沖待ち", "big-2": "沖待ち", "maru-1": "沖待ち" });
    expect(await facts("書き換えたデータ")).toEqual({ 対象物: "2 個", 観測記録: "3 件" });
    await pane().getByRole("button", { name: "元に戻す…" }).click();
    await page.getByRole("dialog", { name: "活動の付け直しを元に戻す" }).getByRole("button", { name: "元に戻す", exact: true }).click();
    await pane().getByRole("heading", { name: "元に戻した" }).waitFor({ timeout: 30_000 });
    expect(await activities()).toEqual(before);
  });

  it("このページは ArcGIS に書かない。断られた頼み・ページの誤りなし", () => {
    expect({ writes, refused, errors }).toEqual({ writes: [], refused: [], errors: [] });
  });
});
