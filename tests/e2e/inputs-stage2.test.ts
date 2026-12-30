// 入力の部品の 2 段目（2026-12-19）: 参考情報・イベント・撮像依頼の承認・個人の関心地域を、MIKAGE の窓口（QGIS_SKYWATCH の
// analysis_server を MIKAGE なしで立てたもの）から開いたダッシュボードで。点・範囲はダッシュボードの地図のパネルで置く・描く。
// 書くのは MIKAGE（の窓口）で、模擬サーバーの表に入る（ページは ArcGIS へ書かない）。テストが模擬サーバーに足したもの・
// 部品が書いたものは終わりに消す（ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const EVENTS = `${REST}/Events/FeatureServer/0`;
const EVENT_LINKS = `${REST}/Events/FeatureServer/1`;
const INFOS = `${REST}/Events/FeatureServer/2`;
const INFO_LINKS = `${REST}/Events/FeatureServer/3`;
const POINTS = `${REST}/Interests/FeatureServer/0`;
const LEDGER = `${REST}/Requests/FeatureServer/0`;
const GROUPS = `${REST}/Requests/FeatureServer/2`;
const APPROVALS = `${REST}/Requests/FeatureServer/5`;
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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Feature = { attributes: Record<string, string | number | null>; geometry?: { x?: number; y?: number; rings?: number[][][] } };

/** 模擬サーバーの表の行（where で絞る）。 */
async function rowsOf(layer: string, where = "1=1"): Promise<Feature[]> {
  const q = new URLSearchParams({ where, outFields: "*", returnGeometry: "true", f: "json" });
  const r = await fetch(`${layer}/query?${q}`);
  return ((await r.json()) as { features: Feature[] }).features;
}

/** 模擬サーバーに書く（テストの準備と後片付けだけ。ページは書かない）。 */
async function edit(layer: string, edits: { adds?: Feature[]; updates?: Feature[]; deletes?: number[] }): Promise<void> {
  const body = new URLSearchParams({ f: "json" });
  if (edits.adds) body.set("adds", JSON.stringify(edits.adds));
  if (edits.updates) body.set("updates", JSON.stringify(edits.updates));
  if (edits.deletes) body.set("deletes", edits.deletes.join(","));
  const r = await fetch(`${layer}/applyEdits`, { method: "POST", body });
  expect(r.ok).toBe(true);
}

async function removeWhere(layer: string, where: string): Promise<void> {
  const oids = (await rowsOf(layer, where)).map((f) => Number(f.attributes.OBJECTID));
  if (oids.length) await edit(layer, { deletes: oids });
}

const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

/** 地図のパネルの中の点（0〜1 の割合）をクリック（dbl: ダブルクリック）。 */
async function clickMap(fx: number, fy: number, dbl = false): Promise<void> {
  const map = page.locator("section[data-panel=map] .ol-viewport");
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  const x = box.x + box.width * fx;
  const y = box.y + box.height * fy;
  if (dbl) await page.mouse.dblclick(x, y);
  else await page.mouse.click(x, y);
}

/** 入力の部品のパネルを「パネルを追加 ▸ MIKAGE の入力」から足す（その部品の枠）。 */
async function addPart(id: string) {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${id}`);
  const part = page.locator(`.inputPart[data-part=${id}]`);
  await part.waitFor({ timeout: 60_000 });
  return part;
}

/** MIKAGE の答えのお知らせ（画面の下の status）。 */
const said = (text: string) => page.waitForSelector(`text=${text}`, { timeout: 30_000 });

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
  // 観測記録のデータと、その地図（描く・置くのに使う）
  await page.evaluate(() => {
    const d = (window as unknown as Win).__analysis.dash;
    d.setDataDefs([{ name: "観測記録", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBS_ID" }], []);
    const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null };
    d.putPanel({ ...base, id: "map", kind: "map", title: "地図", x: 6, y: 0, w: 6, h: 10, data: "観測記録", link: "highlight", text: 'SELECT * FROM "観測記録"' });
  });
  await page.waitForSelector("section[data-panel=map] .ol-viewport", { timeout: 60_000 });
  await settled();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("入力の部品（2 段目）", () => {
  it("参考情報: 地図で場所を置いて保存、選んだ観測記録に紐付け、削除", async () => {
    const part = await addPart("reference");
    await part.locator("text=最近の参考情報（30 日）").waitFor();
    await part.locator("input[aria-label=題名]").fill("e2e 港でクレーン設置");
    await part.locator("input[aria-label=出典]").fill("e2e 新聞");
    await part.locator("select[aria-label=確度]").selectOption("推定");
    await part.locator(".drawButton").click();
    await page.waitForSelector(".mapDrawAsk");
    await clickMap(0.5, 0.5);
    await part.locator(".shapeText:has-text('地点')").waitFor();
    await part.locator("button:has-text('保存')").click();
    await said("参考情報「e2e 港でクレーン設置」を保存");
    const saved = await rowsOf(INFOS, "TITLE = 'e2e 港でクレーン設置'");
    expect(saved).toHaveLength(1);
    expect(saved[0].attributes).toMatchObject({ SOURCE: "e2e 新聞", RELIABILITY: "推定" });
    expect(saved[0].geometry?.x).toBeGreaterThan(130);
    const id = String(saved[0].attributes.INFO_ID);
    // 観測記録を選ぶ（部品の上で 1 つ）→ その記録の参考情報（まだなし）→ 更新で紐付け
    const target = part.locator("select[aria-label=対象の観測記録]");
    const obs = await target.locator("option").nth(1).getAttribute("value");
    await target.selectOption(obs!);
    await part.locator("text=選んだ観測記録の参考情報").waitFor();
    await part.locator("text=紐付いた参考情報なし").waitFor();
    await part.locator("button:has-text('更新')").click();
    await said("紐付け 1 件");
    await part.locator(`.infoRow[data-info="${id}"]`).waitFor();
    expect((await rowsOf(INFO_LINKS, `INFO_ID = '${id}'`)).map((f) => [f.attributes.ITEM_TYPE, f.attributes.ITEM_ID])).toEqual([["observation", obs]]);
    // 保存したあとは聞かずに替わる。直した内容があれば、替える前に聞く
    await part.locator("button:has-text('新しく')").click();
    await expect.poll(() => part.locator("input[aria-label=題名]").inputValue()).toBe("");
    await part.locator("input[aria-label=題名]").fill("書きかけ");
    await part.locator(`.infoRow[data-info="${id}"] button`).first().click();
    await page.click("dialog.modal button:has-text('取消')");
    expect(await part.locator("input[aria-label=題名]").inputValue()).toBe("書きかけ");
    await part.locator(`.infoRow[data-info="${id}"] button`).first().click();
    await page.click("dialog.modal button:has-text('捨てる')");
    await expect.poll(() => part.locator("input[aria-label=題名]").inputValue()).toBe("e2e 港でクレーン設置");
    // 削除（紐付けも消える）
    await part.locator("button:has-text('削除')").click();
    await page.click("dialog.modal button:has-text('削除')");
    await said("参考情報「e2e 港でクレーン設置」を削除");
    expect(await rowsOf(INFOS, `INFO_ID = '${id}'`)).toEqual([]);
    expect(await rowsOf(INFO_LINKS, `INFO_ID = '${id}'`)).toEqual([]);
  });

  it("イベント: 選んだ画像を開いているイベントに入れる・地図で範囲を描いて作る・終了", async () => {
    const part = await addPart("events");
    const sample = part.locator(".eventRow", { hasText: "東京湾 船舶事故（サンプル）" });
    await sample.waitFor({ timeout: 60_000 });
    const target = part.locator("select[aria-label=対象の画像]");
    const image = await target.locator("option").nth(1).getAttribute("value");
    await target.selectOption(image!);
    await sample.locator("button.putIn").click();
    await said("に画像 1 件を入れる");
    await sample.locator(".inside:has-text('1 件')").waitFor();
    const sampleId = await sample.getAttribute("data-event");
    expect((await rowsOf(EVENT_LINKS, `EVENT_ID = '${sampleId}' AND ITEM_ID = '${image}'`)).map((f) => f.attributes.ITEM_TYPE)).toEqual(["image"]);
    // 新しいイベント: 範囲を地図で描く（3 点、ダブルクリックで終わり）
    // 開いたまま 3 時間たってから書き始めたら、始まりの既定は開いたときでなく、書き始めたとき
    const start = part.locator("input[aria-label=始まり]");
    const opened = await start.inputValue();
    await page.evaluate(() => { const real = Date.now; Object.assign(window, { realNow: real }); Date.now = () => real.call(Date) + 3 * 3_600_000; });
    await part.locator("input[aria-label=イベントの名前]").fill("e2e 地震");
    const later = (Date.parse(`${(await start.inputValue()).replace(" ", "T")}:00Z`) - Date.parse(`${opened.replace(" ", "T")}:00Z`)) / 60_000;
    expect(later).toBeGreaterThanOrEqual(180);
    expect(later).toBeLessThan(190);
    await page.evaluate(() => { Date.now = (window as unknown as { realNow: () => number }).realNow; });
    await part.locator("input[aria-label=イベントの名前]").fill("e2e 地震です");
    await part.locator("input[aria-label=イベントの名前]").fill("e2e 地震");
    expect(await start.inputValue()).not.toBe(opened); // 書き始めたあとは動かさない
    await part.locator("select[aria-label=種別]").selectOption("地震");
    await part.locator(".drawButton").click();
    await clickMap(0.4, 0.4);
    await clickMap(0.6, 0.4);
    await clickMap(0.5, 0.6, true);
    await part.locator(".shapeText:has-text('範囲（頂点 3）')").waitFor();
    await part.locator("button:has-text('作成')").click();
    await said("イベント「e2e 地震」を作成・画像 1 件を入れる");
    const made = await rowsOf(EVENTS, "EVENT_NAME = 'e2e 地震'");
    expect(made).toHaveLength(1);
    expect(made[0].attributes.STATUS).toBe("対応中");
    expect(made[0].geometry?.rings?.[0]).toHaveLength(4);
    const id = String(made[0].attributes.EVENT_ID);
    expect((await rowsOf(EVENT_LINKS, `EVENT_ID = '${id}'`)).map((f) => f.attributes.ITEM_ID)).toEqual([image]);
    // 直している途中で終了しても、ほかの欄の直しは残る（終了は一覧から消える）
    await part.locator("input[aria-label=メモ]").fill("書きかけのメモ");
    await part.locator(`.eventRow[data-event="${id}"] button:has-text('終了')`).click();
    await said("イベント「e2e 地震」を終了");
    await part.locator(`.eventRow[data-event="${id}"]`).waitFor({ state: "detached" });
    expect((await rowsOf(EVENTS, `EVENT_ID = '${id}'`))[0].attributes.STATUS).toBe("終了");
    expect(await part.locator("input[aria-label=メモ]").inputValue()).toBe("書きかけのメモ");
    expect(await part.locator("select[aria-label=状態]").inputValue()).toBe("終了");
    // 別のイベントを開く前に聞く
    await sample.locator("button").first().click();
    await page.click("dialog.modal button:has-text('取消')");
    expect(await part.locator("input[aria-label=イベントの名前]").inputValue()).toBe("e2e 地震");
    await sample.locator("button").first().click();
    await page.click("dialog.modal button:has-text('捨てる')");
    await expect.poll(() => part.locator("input[aria-label=イベントの名前]").inputValue()).toBe("東京湾 船舶事故（サンプル）");
    await removeWhere(EVENTS, `EVENT_ID = '${id}'`);
    await removeWhere(EVENT_LINKS, `EVENT_ID = '${id}' OR ITEM_ID = '${image}'`);
  });

  it("撮像依頼の承認: まとめ役の承認待ちを承認する", async () => {
    // 準備: 第2班のまとめ役を自分（root）に、第2班の申請中の依頼を 1 件
    const group = (await rowsOf(GROUPS, "GROUP_NAME = '第2班'"))[0];
    await edit(GROUPS, { updates: [{ attributes: { OBJECTID: group.attributes.OBJECTID, COORDINATORS: "root" } }] });
    const now = Date.now();
    const ring = [[139.85, 35.35], [139.9, 35.35], [139.9, 35.4], [139.85, 35.4], [139.85, 35.35]];
    await edit(LEDGER, { adds: [{ attributes: { REQ_ID: "E2E-REQ-1", REQ_NAME: "e2e 承認待ち", MANAGEMENT_NO: "M-9001", REQUEST_GROUP: "第2班", CATEGORY: "臨時",
      ACHIEVE: "期間内1回", STATUS: "申請中", START_AT: now, END_AT: now + 5 * 86_400_000, PRIORITY: 300, BOOST: 0, KIND: "光学", REQUESTER: "sato",
      CREATED_AT: now, UPDATED_AT: now }, geometry: { rings: [ring] } }] });
    try {
      const part = await addPart("approval");
      const row = part.locator(".requestRow[data-request=E2E-REQ-1]");
      await row.waitFor({ timeout: 60_000 });
      await part.locator("text=まとめ役: 第2班").waitFor();
      await row.locator("[role=checkbox]").click();
      await part.locator("button:has-text('承認')").first().click();
      await said("承認: 1 件");
      await row.waitFor({ state: "detached" });
      expect((await rowsOf(LEDGER, "REQ_ID = 'E2E-REQ-1'"))[0].attributes.STATUS).toBe("有効");
      expect((await rowsOf(APPROVALS, "REQ_ID = 'E2E-REQ-1'")).map((f) => f.attributes.ACTION)).toEqual(["承認"]);
    } finally {
      await removeWhere(LEDGER, "REQ_ID = 'E2E-REQ-1'");
      await removeWhere(APPROVALS, "REQ_ID = 'E2E-REQ-1'");
      await edit(GROUPS, { updates: [{ attributes: { OBJECTID: group.attributes.OBJECTID, COORDINATORS: null } }] });
    }
  });

  it("個人の関心地域・地点: 地図で置いて保存、削除", async () => {
    const part = await addPart("interests");
    await part.locator(".interestRow", { hasText: "サンプルの岸壁" }).waitFor({ timeout: 60_000 });
    // 地域を描きかけて地点に変えたら、描くのはやめる（描き終えた形が地点に付かない）
    const kind = part.locator("select[aria-label=種類]");
    await part.locator("input[aria-label=名前]").fill("e2e 岸壁");
    await kind.selectOption("area");
    await part.locator(".drawButton").click();
    await part.getByText("ダブルクリックで終わり").waitFor();
    await kind.selectOption("point");
    await part.getByText("ダブルクリックで終わり").waitFor({ state: "detached" });
    // 打った名前は残り、別の行を押すと捨てる前に聞く
    expect(await part.locator("input[aria-label=名前]").inputValue()).toBe("e2e 岸壁");
    await part.locator(".interestRow button").first().click();
    await page.click("dialog.modal button:has-text('取消')");
    expect(await part.locator("input[aria-label=名前]").inputValue()).toBe("e2e 岸壁");
    await part.locator(".drawButton").click();
    await clickMap(0.55, 0.45);
    await part.locator("button:has-text('保存')").click();
    await said("「e2e 岸壁」を保存");
    const saved = await rowsOf(POINTS, "INTEREST_NAME = 'e2e 岸壁'");
    expect(saved).toHaveLength(1);
    expect(saved[0].attributes.OWNER_USER).toBe("root");
    expect(saved[0].geometry?.y).toBeGreaterThan(30);
    await part.locator(".interestRow", { hasText: "e2e 岸壁" }).waitFor();
    await part.locator("button:has-text('削除')").click();
    await page.click("dialog.modal button:has-text('削除')");
    await said("「e2e 岸壁」を削除");
    expect(await rowsOf(POINTS, "INTEREST_NAME = 'e2e 岸壁'")).toEqual([]);
  });

  it("保存で出た赤い字は、欄・描いた形を直したら消える。一覧を読めなかった理由は残る（イベント・参考情報・関心地点）", async () => {
    const cases = [
      { id: "events", save: "作成", name: "イベントの名前", why: "名前を入力" },
      { id: "reference", save: "保存", name: "題名", why: "題名を入力" },
      { id: "interests", save: "保存", name: "名前", why: "名前を入力" },
    ];
    for (const c of cases) {
      const part = page.locator(`.inputPart[data-part=${c.id}]`);
      if (!(await part.count())) await addPart(c.id);
      const target = part.locator("select[aria-label=対象の観測記録]");
      if (await target.count()) await target.selectOption(""); // 選んでいると、その記録の参考情報だけが並ぶ
      const name = part.locator(`input[aria-label=${c.name}]`);
      if (await name.inputValue()) await part.locator("button:has-text('新しく')").click();
      await expect.poll(() => name.inputValue()).toBe("");
      const red = part.locator(".box.bad");
      await part.getByRole("button", { name: c.save, exact: true }).click();
      await expect.poll(() => red.allTextContents()).toEqual([c.why]);
      await name.fill("e2e 赤い字");
      await expect.poll(() => red.count(), { message: c.id }).toBe(0);
      if (c.id === "interests") {
        // 形がないと言われたあとは、置いたら消える
        await part.getByRole("button", { name: c.save, exact: true }).click();
        await expect.poll(() => red.allTextContents()).toEqual(["地点を地図のパネルで置く"]);
        await part.locator(".drawButton").click();
        await clickMap(0.5, 0.5);
        await expect.poll(() => red.count(), { message: "置いたあと" }).toBe(0);
      }
      // 一覧を読めなかった理由は、欄とは別のことなので残す
      const list = `**/mikage/input/${c.id}/${c.id === "reference" ? "recent" : "list"}`;
      await page.route(list, (r) => r.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: { message: "e2e 読めない" } }) }));
      const before = errors.length;
      await part.locator("button[aria-label=最新を取得]").click();
      await expect.poll(() => red.allTextContents()).toEqual(["e2e 読めない"]);
      await name.fill("e2e 赤い字 2");
      await page.waitForTimeout(200);
      expect(await red.allTextContents(), c.id).toEqual(["e2e 読めない"]);
      await page.unroute(list);
      errors.splice(before); // ブラウザの「400」の知らせ（ここで返したもの）
      await part.locator("button[aria-label=最新を取得]").click();
      await expect.poll(() => red.count()).toBe(0);
      await name.fill("");
      if (c.id === "interests") await part.locator("button:has-text('描き直し')").click();
    }
  }, 120_000);

  it("開いている間にほかの人が別の項目を直しても、保存で前の値に戻さない（イベント・参考情報・関心地点）", async () => {
    const T = Date.parse("2026-12-01T00:00:30Z");
    type Row = Record<string, string | number | null>;
    const cases: { part: string; layer: string; id: string; row: Row; theirs: Row; list: string }[] = [
      { part: "events", layer: EVENTS, id: "EVENT_ID", row: { EVENT_NAME: "e2e 同時の編集", STATUS: "対応中", START_AT: T, NOTE: "" }, theirs: { EVENT_NAME: "e2e 同時の編集（改）", END_AT: T + 86_400_000 }, list: ".eventRow" },
      { part: "reference", layer: INFOS, id: "INFO_ID", row: { TITLE: "e2e 同時の編集", INFO_TIME: Date.now() - 3_600_000, NOTE: "" }, theirs: { TITLE: "e2e 同時の編集（改）", SUMMARY: "続報" }, list: ".infoRow" },
      { part: "interests", layer: POINTS, id: "INTEREST_ID", row: { INTEREST_NAME: "e2e 同時の編集", OWNER_USER: "root", COLOR: "#f97316", NOTE: "" }, theirs: { INTEREST_NAME: "e2e 同時の編集（改）", COLOR: "#22c55e" }, list: ".interestRow" },
    ];
    for (const c of cases) {
      const id = `e2e-together-${c.part}`;
      const where = `${c.id} = '${id}'`;
      await edit(c.layer, { adds: [{ attributes: { [c.id]: id, ...c.row }, geometry: c.part === "events" ? undefined : { x: 139.7, y: 35.3 } }] });
      const part = page.locator(`.inputPart[data-part=${c.part}]`);
      if (!(await part.count())) await addPart(c.part);
      const target = part.locator("select[aria-label=対象の観測記録]");
      if (await target.count()) await target.selectOption(""); // 選んでいると、その記録の参考情報だけが並ぶ
      await part.locator("button[aria-label=最新を取得]").click();
      await part.locator(c.list, { hasText: "e2e 同時の編集" }).locator("button").first().click({ timeout: 20_000 });
      const name = part.locator("input[aria-label=イベントの名前], input[aria-label=題名], input[aria-label=名前]");
      await expect.poll(() => name.inputValue()).toBe("e2e 同時の編集");
      await part.locator("input[aria-label=メモ]").fill("書き足した");
      // ほかの人が、別の項目を直す
      const [now] = await rowsOf(c.layer, where);
      await edit(c.layer, { updates: [{ attributes: { OBJECTID: now.attributes.OBJECTID, ...c.theirs } }] });
      await part.getByRole("button", { name: "更新", exact: true }).click();
      await expect.poll(async () => (await rowsOf(c.layer, where))[0].attributes, { timeout: 30_000 }).toMatchObject({ ...c.theirs, NOTE: "書き足した" });
      const [saved] = await rowsOf(c.layer, where);
      if (c.part === "events") expect(saved.attributes.START_AT).toBe(T); // 欄は分まで。直していなければ秒も残る
      else expect([saved.geometry?.x, saved.geometry?.y].map((v) => Number(v).toFixed(4))).toEqual(["139.7000", "35.3000"]);
      await removeWhere(c.layer, where);
    }
  }, 120_000);

  it("ページは ArcGIS へ書かない（書くのは MIKAGE）・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
