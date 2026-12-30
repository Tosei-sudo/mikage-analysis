// 画面「データ管理」の「データの点検」: 食い違いの一覧、付け替える・そろえる・1 行ずつ選ぶ、元に戻す、変更の記録。窓口は本物（QGIS_SKYWATCH の
// analysis_server）。このページは ArcGIS へ書かない（notARead）。模擬サーバーのデータはほかの e2e と共有なので、はじめの行を覚えておき、最後に戻す。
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
const CLASSES = "Observations/FeatureServer/1";
const MEMBERS = "Observations/FeatureServer/3";
const RULES = "Alerts/FeatureServer/0";
const TABLES = [RECORDS, CLASSES, MEMBERS, RULES, "DataChanges/FeatureServer/0", "DataChanges/FeatureServer/1"];

type Row = Record<string, string | number | null>;
let browser: Browser;
let page: Page;
let base = "";
const servers: ChildProcess[] = [];
const errors: string[] = [];
const writes: string[] = [];
const had = new Map<string, Row[]>();

function start(user: string, ...more: string[]): Promise<string> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), ...more], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, USERNAME: user } });
  servers.push(server);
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
async function rows(layer: string, where = "1=1"): Promise<Row[]> {
  const r = await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&returnGeometry=false&f=json`);
  return ((await r.json()) as { features: { attributes: Row }[] }).features.map((f) => f.attributes);
}
const send = (layer: string, op: string, body: Record<string, string>) => fetch(`${REST}/${layer}/${op}`, { method: "POST", body: new URLSearchParams({ ...body, f: "json" }) });
async function add(layer: string, list: Row[]): Promise<void> {
  const answer = (await (await send(layer, "addFeatures", { features: JSON.stringify(list.map((attributes) => ({ attributes }))) })).json()) as { addResults: { success: boolean }[] };
  expect(answer.addResults.every((x) => x.success)).toBe(true);
}
async function open(at: string): Promise<Page> {
  const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  p.setDefaultTimeout(8_000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  p.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  await p.goto(at);
  return p;
}
async function shoot(name: string): Promise<void> {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `data-check-${name}.png`) });
}

const said = async (id: string) => { const r = (await rows(RECORDS, `OBS_ID = 'e2e-dc-${id}'`))[0]; return `${r.KIND} ${r.CLASS_ID}`; };
const items = () => page.getByRole("region", { name: "点検の項目" });
/** 項目を開く（「分類体系にない種別 観測記録」）。 */
const item = (label: string, table: string) => items().locator(".checkItem", { hasText: label }).filter({ has: page.getByText(table, { exact: true }) });
const pane = () => page.getByRole("region", { name: "食い違いの行" });
const line = (text: string) => pane().locator(".checkRows tbody tr", { hasText: text });
const dialog = () => page.getByRole("dialog");
const result = () => pane().getByRole("region", { name: "直した結果" });
/** 見本の「船舶 > 貨物船」の分類 ID（表では空: 名前から決まる）。 */
const ship = "b85a79a7-d5d7-5554-be29-bd2786fad4ea";

beforeAll(async () => {
  for (const t of TABLES) had.set(t, await rows(t));
  const record = (id: string, kind: string, classId: string | null, more: Row = {}): Row => ({ OBS_ID: `e2e-dc-${id}`, IMAGE_ID: "E2E", IMAGE_NAME: "E2E.tif", IMAGE_TIME: 1798000000000 + Number(id), OBJECT_ID: `e2e-dc-${id}`, OBJECT_NAME: `点検の船 ${id}`, KIND: kind, CLASS_ID: classId, PRESENT: 1, CREATED_AT: 1, UPDATED_AT: 1, ...more });
  await add(RECORDS, [
    record("1", "船舶 > 消えた分類", "E2E-GONE"), record("2", "船舶 > 消えた分類", "E2E-GONE"), record("3", "船舶 > 別の消えた分類", null),
    record("4", "船舶 > 貨物船", "E2E-OLD"),
    record("5", "船舶 > 貨物船", ship, { OBJECT_ID: "e2e-dc-split", OBJECT_NAME: "割れた対象物" }), record("6", "航空機", null, { OBJECT_ID: "e2e-dc-split", OBJECT_NAME: "割れた対象物" }),
  ]);
  await add(MEMBERS, [{ MEMBER_ID: "e2e-dc-a", CLASS_PATH: "船舶 > 貨物船", MEMBER_NAME: "点検丸" }, { MEMBER_ID: "e2e-dc-b", CLASS_PATH: "船舶 > 貨物船", MEMBER_NAME: "点検 丸" }]);
  await add(RULES, [{ KIND: "船舶", GEOFENCE_NAME: "なくなった場所", ACTIVITIES: "*", ACTIVE: 1 }]);
  base = await start("root");
  browser = await chromium.launch();
  page = await open(`${base}#data-manage/check`);
  await page.locator("#manageRoot").waitFor({ timeout: 60_000 });
}, 120_000);
afterAll(async () => {
  for (const s of servers) s.kill();
  await browser?.close();
  for (const t of TABLES) {
    const before = had.get(t);
    if (!before) continue;
    const ids = new Set(before.map((r) => r.OBJECTID));
    const now = await rows(t);
    const more = now.filter((r) => !ids.has(r.OBJECTID)).map((r) => r.OBJECTID);
    if (more.length) await send(t, "deleteFeatures", { objectIds: more.join(",") });
    const changed = before.filter((r) => JSON.stringify(now.find((x) => x.OBJECTID === r.OBJECTID)) !== JSON.stringify(r));
    if (changed.length) await send(t, "updateFeatures", { features: JSON.stringify(changed.map((attributes) => ({ attributes }))) });
  }
});

describe("データの点検", () => {
  it("押すまで点検しない。終わると、食い違いのあった項目だけを組ごとに出し、はじめの項目を開く", async () => {
    await page.getByText("点検だけでは何も書き換えない").waitFor();
    await page.getByRole("button", { name: "点検する" }).click();
    await items().getByText(/項目に食い違い/).waitFor({ timeout: 60_000 });
    await item("分類体系にない種別", "観測記録").click();
    await line("船舶 › 消えた分類").waitFor();
    expect(await line("船舶 › 消えた分類").innerText()).toMatch(/点検の船 1.*\s2$/s);
    expect(new URL(page.url()).hash).toBe("#data-manage/check");
    await shoot("lines");
  });

  it("選んだ行を、分類の木から選んだ分類に付け替える。行は一覧から消え、元に戻せる", async () => {
    expect(await pane().getByRole("button", { name: "付け替える…" }).isDisabled()).toBe(true);
    await pane().getByRole("checkbox", { name: "船舶 > 消えた分類", exact: true }).click();
    await pane().getByText("選んだ 1 行").waitFor();
    await pane().getByRole("button", { name: "付け替える…" }).click();
    await dialog().getByText("観測記録 2 件（「船舶 › 消えた分類」）").waitFor();
    expect(await page.locator("#btnFix").isDisabled()).toBe(true);
    await dialog().getByRole("searchbox").fill("貨物船");
    await dialog().getByRole("radio", { name: "船舶 › 貨物船", exact: true }).click();
    await dialog().getByRole("textbox", { name: "理由" }).fill("消した分類の残り");
    await shoot("ask");
    await page.click("#btnFix");
    await result().getByRole("heading", { name: "2 件を直した" }).waitFor({ timeout: 30_000 });
    expect([await said("1"), await said("2")]).toEqual([`船舶 > 貨物船 ${ship}`, `船舶 > 貨物船 ${ship}`]);
    await expect.poll(() => line("船舶 › 消えた分類").count()).toBe(0);
    expect(await line("船舶 › 別の消えた分類").count()).toBe(1);
    await shoot("done");
    await result().getByRole("button", { name: "元に戻す…" }).click();
    await dialog().getByRole("button", { name: "元に戻す", exact: true }).click();
    await result().getByRole("heading", { name: "元に戻した" }).waitFor({ timeout: 30_000 });
    expect(await said("1")).toBe("船舶 > 消えた分類 E2E-GONE");
    await line("船舶 › 消えた分類").waitFor();
  });

  it("選ばなければ全部を直す。名前と ID をそろえる", async () => {
    await item("種別と分類 ID", "観測記録").click();
    await line("分類 ID が違う").first().waitFor();
    await pane().getByRole("button", { name: "そろえる…" }).click();
    await dialog().getByText("名前と ID を、今の登録に合わせる").waitFor();
    await page.click("#btnFix");
    await result().getByRole("heading", { name: /件を直した/ }).waitFor({ timeout: 30_000 });
    expect(await said("4")).toBe(`船舶 > 貨物船 ${ship}`);
    await pane().getByText("残りなし").waitFor();
  });

  it("付け替える先を、登録から検索して選ぶ", async () => {
    await item("登録のないジオフェンス", "通報の条件").click();
    await pane().getByRole("button", { name: "付け替える…" }).click();
    const first = dialog().getByRole("radio").first();
    await first.waitFor();
    const name = String((await rows("Alerts/FeatureServer/1"))[0]?.GEOFENCE_NAME ?? "");
    await dialog().getByRole("searchbox").fill(name);
    await dialog().getByRole("radio", { name: new RegExp(name) }).first().click();
    await page.click("#btnFix");
    await result().getByRole("heading", { name: "1 件を直した" }).waitFor({ timeout: 30_000 });
    expect((await rows(RULES)).filter((r) => r.GEOFENCE_NAME === "なくなった場所")).toEqual([]);
  });

  it("大分類が割れた対象物は、行ごとに残す分類を選ぶ", async () => {
    await item("大分類が 2 つ以上の対象物", "観測記録").click();
    await line("割れた対象物").getByRole("button", { name: "分類を選ぶ…" }).click();
    await dialog().getByRole("radio", { name: /船舶 › 貨物船/ }).click();
    await page.click("#btnFix");
    await result().getByRole("heading", { name: "1 件を直した" }).waitFor({ timeout: 30_000 });
    expect([await said("5"), await said("6")]).toEqual([`船舶 > 貨物船 ${ship}`, `船舶 > 貨物船 ${ship}`]);
  });

  it("同じ名前の個体は、個体の統合を開く", async () => {
    await item("同じ名前の個体", "個体の表").click();
    expect(await line("点検丸").getByRole("link", { name: "統合…" }).getAttribute("href")).toBe("#data-manage/individuals/e2e-dc-a,e2e-dc-b");
    expect(await pane().getByRole("checkbox").count()).toBe(0);
    await shoot("same");
  });

  it("直したことは、変更の記録に残る", async () => {
    await page.getByRole("navigation", { name: "データ管理の画面" }).getByRole("button", { name: "変更の記録" }).click();
    const back = page.locator(".manageChanges tbody tr", { hasText: "消した分類の残り" });
    for (const text of ["点検の直し", "観測記録: 分類体系にない種別", "「船舶 › 貨物船」に付け替え", "元に戻した"]) expect(await back.innerText()).toContain(text);
    await back.getByTitle("中身を表示").click();
    await dialog().getByRole("region", { name: "対象の行 1" }).getByText("船舶 › 消えた分類").waitFor();
    await shoot("changes");
    await page.keyboard.press("Escape");
  });

  it("このページは ArcGIS に書かない。ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
