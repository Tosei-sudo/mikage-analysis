// 画面「データ管理」: 分類・活動・個体の統合・似た名前の組・手で直すもの・変更の記録・元に戻す・新しく増えた項目。窓口は本物（QGIS_SKYWATCH の analysis_server）で、
// 管理者（root・全部の担当）と、判読だけの人（sato）の 2 台を立てる。このページは ArcGIS へ書かない（notARead）。
// 模擬サーバーのデータはほかの e2e と共有なので、はじめの行を覚えておき、最後に戻す。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { inMenu, viewName } from "./menu";
import { notARead } from "./reads";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const REST = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services`;
const RECORDS = "Observations/FeatureServer/0";
const CLASSES = "Observations/FeatureServer/1";
const MEMBERS = "Observations/FeatureServer/3";
const RULES = "Alerts/FeatureServer/0";
const BOARDS = "Dashboards/FeatureServer/0";
const TABLES = [RECORDS, CLASSES, MEMBERS, RULES, BOARDS, "DataChanges/FeatureServer/0", "DataChanges/FeatureServer/1"];
const BOARD = "E2E-MANAGE";

type Row = Record<string, string | number | null>;
let browser: Browser;
let page: Page;
let base = "";
let plain = "";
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
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `data-manage-${name}.png`) });
}

const kinds = async () => Object.fromEntries((await rows(RECORDS, "OBS_ID LIKE 'e2e-dm-%'")).map((r) => [String(r.OBS_ID).slice(-1), r.KIND]));
const paths = async () => (await rows(CLASSES)).map((r) => r.PATH);
const box = (name: string) => page.getByRole("checkbox", { name, exact: true });
const pane = () => page.getByRole("region", { name: "統合の内容" });
const side = (name: string) => page.getByRole("navigation", { name: "データ管理の画面" }).getByRole("button", { name });
/** 表の「名前: 件数」。 */
const facts = (name: string) => page.locator(`dl[aria-label="${name}"] > div`).evaluateAll((list) => Object.fromEntries(list.map((d) => [d.querySelector("dt")!.textContent, d.querySelector("dd")!.textContent])));

const ship = (id: string, kind: string, classId: string, more: Row = {}): Row => ({ OBS_ID: `e2e-${id}`, IMAGE_ID: "E2E", IMAGE_NAME: "E2E.tif", IMAGE_TIME: 1798000000000, OBJECT_ID: `e2e-${id}`, OBJECT_NAME: kind.split(" > ").at(-1)!, KIND: kind, CLASS_ID: classId, PRESENT: 1, CREATED_AT: 1, UPDATED_AT: 1, ...more });

beforeAll(async () => {
  for (const t of TABLES) had.set(t, await rows(t));
  await add(CLASSES, [
    { PATH: "船舶 > 貨物", CLASS_ID: "E2E-CARGO", ACTIVITIES: "停泊,沖待ち", SPECS: "{\"別名\":\"カーゴ\"}", SORT_ORDER: 90 },
    { PATH: "船舶 > 貨物 > RORO船", CLASS_ID: "E2E-RORO", SORT_ORDER: 91 },
  ]);
  await add(RECORDS, [ship("dm-1", "船舶 > 貨物", "E2E-CARGO"), ship("dm-2", "船舶 > 貨物", "E2E-CARGO", { DELETED_AT: 5 }), ship("dm-3", "船舶 > 貨物 > RORO船", "E2E-RORO")]);
  await add(RULES, [{ KIND: "船舶 > 貨物", ACTIVITIES: "*", ACTIVE: 1 }]);
  const layout = { format: "mikage-dashboard", version: 1, params: [], data: [{ name: "貨物の記録", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION WHERE KIND = '船舶 > 貨物'", key: "" }], links: [], panels: [] };
  await add(BOARDS, [{ DASHBOARD_ID: BOARD, TITLE: "貨物の出入り", OWNER_USER: "root", SHARED: 1, LAYOUT: JSON.stringify(layout), REVISION: 1 }]);
  [base, plain] = await Promise.all([start("root"), start("sato", "--roles", "OBSERVER")]);
  browser = await chromium.launch();
  page = await open(`${base}#data-manage/merge/E2E-CARGO`);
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

describe("分類の統合", () => {
  it("アドレスの分類にチェックを付けて開く。1 つだけなら、似た名前の分類から足せる", async () => {
    expect(await viewName(page)).toContain("データ管理");
    await expect.poll(() => box("船舶 › 貨物").isChecked()).toBe(true);
    await pane().getByRole("heading", { name: "「貨物」と統合する分類を選択" }).waitFor();
    await pane().getByRole("button", { name: "船舶 › 貨物船 を追加" }).click();
    await pane().getByRole("heading", { name: "2 つの分類を「貨物船」に統合" }).or(pane().getByRole("heading", { name: "2 つの分類を「貨物」に統合" })).waitFor();
    // アドレスは、分類にチェックを付ける前の形に戻る（再読み込みで、同じチェックに戻さない）
    expect(new URL(page.url()).hash).toBe("#data-manage");
  });

  it("残す分類を選ぶと、件数・両方に値がある項目・手で直すものが出る", async () => {
    await pane().getByRole("radio", { name: "船舶 › 貨物船" }).click();
    await pane().getByRole("heading", { name: "2 つの分類を「貨物船」に統合" }).waitFor();
    await expect.poll(() => facts("同時に書き換えるデータ")).toEqual({ 観測記録: "3 件", 下の分類: "1 を移動", 通報の条件: "1 件" });
    await pane().getByText("観測記録のうち 1 件は削除済み").waitFor();
    await pane().getByText("貨物船（残す分類）").waitFor();
    await pane().getByText("手動で修正する項目 1 件").waitFor();
    await pane().getByRole("button", { name: "一覧を表示" }).click();
    const list = page.getByRole("dialog", { name: "手動で修正する項目 1 件" });
    expect(await list.getByRole("link", { name: "貨物の出入り" }).getAttribute("href")).toBe(`#dashboard/${BOARD}`);
    await list.getByText("「船舶 › 貨物」: データ「貨物の記録」の SQL").waitFor();
    await page.keyboard.press("Escape");
    await pane().getByRole("checkbox", { name: "「貨物」を「貨物船」の別名に残す" }).waitFor();
    await shoot("ask");
  });

  it("似た名前の組を押すと、その組にチェックが付く", async () => {
    await page.getByRole("button", { name: "チェックをすべて解除" }).click();
    await page.getByRole("tab", { name: "似た名前の組 1" }).click();
    await page.locator(".manageGroup").click();
    await pane().getByRole("heading", { name: /2 つの分類を/ }).waitFor();
    await page.getByRole("tab", { name: "分類", exact: true }).click();
    expect([await box("船舶 › 貨物").isChecked(), await box("船舶 › 貨物船").isChecked()]).toEqual([true, true]);
  });

  it("別名で検索できる。チェックは残る", async () => {
    await page.getByRole("searchbox", { name: "分類の検索" }).fill("カーゴ");
    await expect.poll(() => page.locator(".manageRow").count()).toBe(2);
    await page.locator(".manageRow", { hasText: "別名「カーゴ」" }).waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator(".manageRow").count()).toBeGreaterThan(5);
    expect(await box("船舶 › 貨物").isChecked()).toBe(true);
  });

  it("見ていた件数とちがえば、書かずに新しい件数を出す", async () => {
    await pane().getByRole("radio", { name: "船舶 › 貨物船" }).click();
    await expect.poll(() => facts("同時に書き換えるデータ")).toMatchObject({ 観測記録: "3 件" });
    await page.waitForFunction(() => !(document.querySelector("#btnMerge") as HTMLButtonElement | null)?.disabled);
    await add(RECORDS, [ship("dm-4", "船舶 > 貨物", "E2E-CARGO")]);
    await page.getByRole("textbox", { name: "理由" }).fill("同じ意味の分類");
    await page.click("#btnMerge");
    await pane().getByText("件数が変化したため未統合").waitFor();
    await expect.poll(() => facts("同時に書き換えるデータ")).toMatchObject({ 観測記録: "4 件" });
    expect(await kinds()).toMatchObject({ 1: "船舶 > 貨物" });
  });

  it("統合すると、記録・下の分類・通報の条件が書き換わり、分類は 1 つになる", async () => {
    await page.click("#btnMerge");
    await pane().getByRole("heading", { name: "統合が完了" }).waitFor({ timeout: 30_000 });
    expect(await kinds()).toEqual({ 1: "船舶 > 貨物船", 2: "船舶 > 貨物船", 3: "船舶 > 貨物船 > RORO船", 4: "船舶 > 貨物船" });
    const now = await paths();
    expect(now).toContain("船舶 > 貨物船 > RORO船");
    expect(now).not.toContain("船舶 > 貨物");
    expect((await rows(RULES)).filter((r) => r.KIND === "船舶 > 貨物")).toEqual([]);
    expect(await facts("書き換えたデータ")).toMatchObject({ 観測記録: "4 件", 通報の条件: "1 件" });
    // 手で直すものは、直すまで残る
    await pane().getByText("手動で修正する項目 1 件").waitFor();
    expect(await box("船舶 › 貨物").count()).toBe(0);
    await shoot("done");
  });
});

describe("変更の記録", () => {
  it("だれが・なぜ・何件かが残り、元に戻せる", async () => {
    await side("変更の記録").click();
    expect(new URL(page.url()).hash).toBe("#data-manage/changes");
    const line = page.locator(".manageChanges tbody tr").first();
    for (const text of ["分類の統合", "貨物 → 貨物船", "同じ意味の分類", "5 件", "root", "完了"]) expect(await line.innerText()).toContain(text);
    await line.getByTitle("内容を表示").click();
    const dialog = page.getByRole("dialog", { name: "分類の統合" });
    await dialog.getByText("船舶 › 貨物 → 船舶 › 貨物船").waitFor();
    await expect.poll(() => facts("書き換えたデータ")).toMatchObject({ 観測記録: "4 件" });
    await page.keyboard.press("Escape");
    await line.getByRole("button", { name: "元に戻す…" }).click();
    await page.getByRole("dialog", { name: "分類の統合を元に戻す" }).getByRole("button", { name: "元に戻す", exact: true }).click();
    await line.getByText("元に戻した").waitFor({ timeout: 30_000 });
    expect(await line.getByRole("button", { name: "元に戻す…" }).count()).toBe(0);
    expect(await kinds()).toEqual({ 1: "船舶 > 貨物", 2: "船舶 > 貨物", 3: "船舶 > 貨物 > RORO船", 4: "船舶 > 貨物" });
    expect(await paths()).toContain("船舶 > 貨物");
    await shoot("changes");
    // アドレスのまま開き直しても、変更の記録
    await page.reload();
    await line.waitFor({ timeout: 60_000 });
  });

  it("途中で止まった変更があれば、メニューに印。次は選べず、続きからか元に戻す", async () => {
    const half = { id: "HALF", kind: "CLASS_MERGE", state: "RUNNING", before: ["航空機 > 輸送ヘリ"], after: "航空機 > 輸送ヘリコプター", reason: "", rows: 310, total: 902, back: null, by: "sato", at: 1798000000000, doneAt: null, undoneBy: "", undoneAt: null, running: false, problem: "通信が切れた", can: { resume: true, undo: true } };
    const asked: string[] = [];
    await page.route("**/data_manage/home", async (r) => {
      const v = (await (await r.fetch({ headers: { ...r.request().headers(), "sec-fetch-site": "same-origin" } })).json()) as { changes: unknown[] };
      await r.fulfill({ json: { ...v, changes: [half, ...v.changes], open: "HALF" } });
    });
    await page.route("**/data_manage/resume", (r) => { asked.push(r.request().postData() ?? ""); return r.fulfill({ status: 400, json: { error: { message: "ほかの人が実行中" } } }); });
    await side("更新").click();
    await side("変更の記録 1").waitFor();
    expect(await page.locator("#mainMenu .tabCount").innerText()).toBe("1");
    const line = page.locator(".manageChanges tbody tr").first();
    expect(await line.innerText()).toContain("310 / 902 件");
    await side("分類の統合").click();
    await pane().getByRole("heading", { name: "途中で停止した変更あり" }).waitFor();
    await pane().getByText("停止した理由: 通信が切れた").waitFor();
    expect(await box("船舶 › 貨物船").isDisabled()).toBe(true);
    await shoot("half");
    await pane().getByRole("button", { name: "再開" }).click();
    await page.locator("#status", { hasText: "再開に失敗: ほかの人が実行中" }).waitFor();
    expect(asked).toEqual([JSON.stringify({ id: "HALF" })]);
    await page.unrouteAll({ behavior: "wait" });
  });
});

describe("活動の統合・個体の統合", () => {
  beforeAll(async () => {
    const roro = (await rows(CLASSES, "CLASS_ID = 'E2E-RORO'"))[0];
    await send(CLASSES, "updateFeatures", { features: JSON.stringify([{ attributes: { OBJECTID: roro.OBJECTID, ACTIVITIES: "停泊,横付け" } }]) });
    await add(MEMBERS, [{ MEMBER_ID: "E2E-M1", CLASS_PATH: "船舶 > 貨物船", MEMBER_NAME: "SHIRANAMI", SORT_ORDER: 90 }, { MEMBER_ID: "E2E-M2", CLASS_PATH: "船舶 > 貨物", MEMBER_NAME: "Shiranami", SORT_ORDER: 91 }]);
    const [cargo, name] = ["船舶 > 貨物", { OBJECT_NAME: "Shiranami", MEMBER_ID: "E2E-M2", OBJECT_ID: "e2e-o2" }];
    await add(RECORDS, [
      ship("act-1", cargo, "E2E-CARGO", { ACTIVITY: "横付け" }), ship("act-2", cargo, "E2E-CARGO", { ACTIVITY: "横づけ" }), ship("act-3", cargo, "E2E-CARGO", { ACTIVITY: "停泊" }),
      ship("who-1", "船舶 > 貨物船", "", { OBJECT_NAME: "SHIRANAMI", MEMBER_ID: "E2E-M1", OBJECT_ID: "e2e-o1" }), ship("who-2", "船舶 > 貨物船", "", { OBJECT_NAME: "SHIRANAMI", MEMBER_ID: "E2E-M1", OBJECT_ID: "e2e-o1", IMAGE_ID: "E2E-B" }),
      ship("who-3", cargo, "E2E-CARGO", name),
    ]);
    await page.goto(`${base}#data-manage/activities`);
    await page.reload();
    await page.locator(".manageRow").first().waitFor({ timeout: 60_000 });
  });

  it("活動は、1 つなら言葉の変更、2 つ以上なら統合。残す言葉は新しくてもよい", async () => {
    await page.getByRole("combobox", { name: "範囲" }).selectOption("船舶");
    await page.getByRole("searchbox", { name: "活動の検索" }).fill("横");
    await expect.poll(() => page.locator(".manageRow").count()).toBe(2);
    expect(await page.locator(".manageRow", { hasText: "横づけ" }).innerText()).toContain("手入力のみ");
    await box("横づけ").click();
    await pane().getByRole("heading", { name: "「横づけ」と統合する活動を選択" }).waitFor();
    await pane().getByRole("textbox", { name: "残す言葉" }).fill("接舷");
    await pane().getByRole("heading", { name: "「横づけ」を「接舷」に変更" }).waitFor();
    await expect.poll(() => facts("同時に書き換えるデータ")).toEqual({ 観測記録: "1 件" });
    await box("横付け").click();
    await pane().getByRole("heading", { name: "2 つの活動を「接舷」に統合" }).waitFor();
    await expect.poll(() => facts("同時に書き換えるデータ")).toEqual({ 観測記録: "2 件", 分類の活動: "1 つの分類" });
    await shoot("activity");
    await page.locator("#btnMerge:enabled").click();
    await pane().getByRole("heading", { name: "統合が完了" }).waitFor({ timeout: 30_000 });
    expect((await rows(RECORDS, "OBS_ID LIKE 'e2e-act-%'")).map((r) => r.ACTIVITY)).toEqual(["接舷", "接舷", "停泊"]);
    expect((await rows(CLASSES, "CLASS_ID = 'E2E-RORO'"))[0].ACTIVITIES).toBe("停泊,接舷");
    await page.getByRole("searchbox", { name: "活動の検索" }).fill("接舷");
    await box("接舷").waitFor();
  });

  it("個体は、同じ画像に両方の記録があれば、押す前に知らせる。対象物も 1 つになる", async () => {
    await side("個体の統合").click();
    expect(new URL(page.url()).hash).toBe("#data-manage/individuals");
    await page.getByRole("tab", { name: /似た名前の組/ }).click();
    await page.locator(".manageGroup", { hasText: "SHIRANAMI" }).click();
    await pane().getByRole("heading", { name: "2 つの個体を「SHIRANAMI」に統合" }).waitFor();
    await pane().getByText("同じ画像に両方の記録あり（1 枚）").waitFor();
    await expect.poll(() => facts("同時に書き換えるデータ")).toMatchObject({ 観測記録: "1 件", 対象物: "1 を合わせる" });
    await shoot("individual");
    await page.locator("#btnMerge:enabled").click();
    await pane().getByRole("heading", { name: "統合が完了" }).waitFor({ timeout: 30_000 });
    expect((await rows(RECORDS, "OBS_ID = 'e2e-who-3'"))[0]).toMatchObject({ MEMBER_ID: "E2E-M1", OBJECT_ID: "e2e-o1", OBJECT_NAME: "SHIRANAMI", KIND: "船舶 > 貨物船" });
    expect(await rows(MEMBERS, "MEMBER_ID = 'E2E-M2'")).toEqual([]);
  });

  it("アドレスの個体にチェックを付けて開く。ない個体は知らせる", async () => {
    await page.goto(`${base}#data-manage/individuals/E2E-M1,E2E-M2`);
    await pane().getByRole("heading", { name: "「SHIRANAMI」と統合する個体を選択" }).waitFor();
    await page.locator("#status", { hasText: "アドレスの個体のうち、現在の分類体系にないものあり" }).waitFor();
    await page.getByRole("button", { name: "チェックをすべて解除" }).click();
    expect(new URL(page.url()).hash).toBe("#data-manage/individuals");
  });

  it("変更の記録に、種類と前の名前が残り、元に戻せる", async () => {
    await side("変更の記録").click();
    const line = (kind: string) => page.locator(".manageChanges tbody tr", { hasText: kind }).first();
    expect(await line("個体の統合").innerText()).toContain("Shiranami（船舶 › 貨物） → SHIRANAMI（船舶 › 貨物船）");
    expect(await line("活動の統合").innerText()).toMatch(/横づけ・横付け → 接舷|横付け・横づけ → 接舷/);
    await line("活動の統合").getByRole("button", { name: "元に戻す…" }).click();
    await page.getByRole("dialog", { name: "活動の統合を元に戻す" }).getByRole("button", { name: "元に戻す", exact: true }).click();
    await line("活動の統合").getByText("元に戻した").waitFor({ timeout: 30_000 });
    expect((await rows(RECORDS, "OBS_ID LIKE 'e2e-act-%'")).map((r) => r.ACTIVITY)).toEqual(["横付け", "横づけ", "停泊"]);
  });
});

describe("新しく増えた項目", () => {
  const line = (name: string) => page.locator(".newsRow", { hasText: name });
  const item = () => page.getByRole("region", { name: "項目の内容" });
  const heading = (name: string) => item().getByRole("heading", { level: 2, name }).waitFor();
  const tab = (name: string | RegExp) => page.getByRole("tab", { name }).click();

  it("始める前は、いつから増えたものを見るかを選ぶ。今日からなら 0 件", async () => {
    await side("新しく増えた項目").click();
    expect(new URL(page.url()).hash).toBe("#data-manage/news");
    await page.getByRole("radio", { name: "今日から" }).click();
    await shoot("news-first");
    await page.getByRole("button", { name: "開始" }).click();
    await page.getByText("未確認の項目なし").waitFor();
  });

  it("増えた分類・活動・個体が、登録した人・件数・似た名前つきで並ぶ。未確認の数はメニューにも", async () => {
    await add(CLASSES, [{ PATH: "船舶 > 貨物線", CLASS_ID: "E2E-NEW", SORT_ORDER: 95 }]);
    await add(MEMBERS, [{ MEMBER_ID: "E2E-M9", CLASS_PATH: "船舶 > 貨物船", MEMBER_NAME: "ＳＨＩＲＡＮＡＭＩ", SORT_ORDER: 95 }]);
    await add(RECORDS, [ship("new-1", "船舶 > 貨物線", "E2E-NEW", { ACTIVITY: "入航", OBSERVER: "sato", CREATED_AT: Date.now() })]);
    // 開き直すと、画面を開く前からメニューに数が付く
    await page.goto(`${base}#feed`);
    await page.reload();
    await expect.poll(() => page.locator("#mainMenu .tabCount").innerText().catch(() => ""), { timeout: 60_000 }).toBe("3");
    await page.goto(`${base}#data-manage/news`);
    await line("貨物線").waitFor({ timeout: 60_000 });
    await side("新しく増えた項目 3").waitFor();
    await expect.poll(() => line("入航").innerText()).toMatch(/活動\s*船舶 入航手入力/);
    await expect.poll(() => line("貨物線").innerText()).toMatch(/1 件/);
    await expect.poll(() => line("ＳＨＩＲＡＮＡＭＩ").innerText()).toContain("似た名前 1");
    await page.getByRole("checkbox", { name: "似た名前のないもののみ" }).click();
    await expect.poll(() => page.locator(".newsRow").count()).toBe(1);
    await page.getByRole("checkbox", { name: "似た名前のないもののみ" }).click();
    await line("入航").getByRole("button").click();
    await heading("船舶の活動 入航");
    await expect.poll(() => facts("使用状況")).toMatchObject({ 観測記録: "1 件", 使用者: expect.stringMatching(/ 1$/) });
    await item().getByRole("region", { name: "最近の記録" }).getByText("貨物線").waitFor();
    await item().getByRole("region", { name: "「船舶」の他の活動" }).getByRole("button", { name: "停泊 に統合" }).waitFor();
    await shoot("news");
  });

  it("「このまま」で次の項目へ。確認済みから、未確認に戻せる", async () => {
    await page.locator("#btnKeep").click();
    await expect.poll(() => page.locator(".newsRow").count()).toBe(2);
    await side("新しく増えた項目 2").waitFor();
    expect(await page.locator(".newsRow button[aria-current]").count()).toBe(1);
    await tab("確認済み");
    await heading("船舶の活動 入航");
    await item().getByText("確認済み（このまま）").waitFor();
    await item().getByRole("button", { name: "未確認に戻す" }).click();
    await page.getByText("確認済みの項目なし").waitFor();
    await tab("未確認");
    await side("新しく増えた項目 3").waitFor();
    // まとめて
    await tab(/^活動/);
    await page.getByRole("checkbox", { name: "すべて選択" }).click();
    await page.getByRole("button", { name: "選択した 1 件をこのまま残す" }).click();
    await page.getByText("該当する項目なし").waitFor();
    await tab(/^すべて/);
    await expect.poll(() => page.locator("#mainMenu .tabCount").innerText()).toBe("2");
  });

  it("「統合…」で統合の欄が右に開き、終わると次の項目へ", async () => {
    await line("貨物線").getByRole("button").click();
    await item().getByRole("button", { name: "船舶 › 貨物船 に統合" }).click();
    await pane().getByRole("heading", { name: "2 つの分類を「貨物船」に統合" }).waitFor();
    await pane().getByRole("button", { name: "「貨物線」に戻る" }).click();
    await heading("船舶 › 貨物線");
    await item().getByRole("button", { name: "船舶 › 貨物船 に統合" }).click();
    await expect.poll(() => facts("同時に書き換えるデータ")).toMatchObject({ 観測記録: "1 件" });
    await shoot("news-merge");
    await page.locator("#btnMerge:enabled").click();
    await pane().getByRole("heading", { name: "統合が完了" }).waitFor({ timeout: 30_000 });
    expect((await rows(RECORDS, "OBS_ID = 'e2e-new-1'"))[0].KIND).toBe("船舶 > 貨物船");
    await side("新しく増えた項目 1").waitFor();
    await pane().getByRole("button", { name: "次の項目へ" }).click();
    await heading("船舶 › 貨物船 ＳＨＩＲＡＮＡＭＩ");
    // 統合の指定は残らない
    await side("分類の統合").click();
    await pane().getByText("左の表で、統合する分類をすべてチェック").waitFor();
  });
});

describe("だれが使えるか", () => {
  it("管理者でない人には、メニューに出ない。アドレスで開いても理由だけ", async () => {
    const other = await open(`${plain}#data-manage`);
    await other.locator("#status", { hasText: "アドレスの画面「データ管理」は使用不可" }).waitFor({ timeout: 60_000 });
    expect(await inMenu(other, () => other.locator("#viewManage").count())).toBe(0);
    await other.context().close();
    expect(await inMenu(page, () => page.locator("#viewManage").count())).toBe(1);
  });

  it("このページは ArcGIS に書かない。ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
