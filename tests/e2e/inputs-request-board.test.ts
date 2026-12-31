// 入力の部品「撮像依頼の有効・無効」（まとめ役のボード）と「撮像依頼の詳細」（2026-12-19）を、MIKAGE の窓口（QGIS_SKYWATCH の
// analysis_server を MIKAGE なしで立てたもの）から開いたダッシュボードで。カードをマウスでドラッグして枠へ（承認・停止・再開・差し戻し）、
// 押すと選択になり詳細のパネルがその依頼に、ほかのパネルの選択でカードを絞る。書くのは MIKAGE（の窓口）。
// テストが模擬サーバーに足したもの・部品が書いたものは終わりに消す（ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const LEDGER = `${REST}/Requests/FeatureServer/0`;
const GROUPS = `${REST}/Requests/FeatureServer/2`;
const APPROVALS = `${REST}/Requests/FeatureServer/5`;
const DAY = 86_400_000;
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
type Feature = { attributes: Record<string, string | number | null>; geometry?: { rings?: number[][][] } };

async function rowsOf(layer: string, where = "1=1"): Promise<Feature[]> {
  const q = new URLSearchParams({ where, outFields: "*", returnGeometry: "false", f: "json" });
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

async function addPart(id: string) {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${id}`);
  const part = page.locator(`.inputPart[data-part=${id}]`);
  await part.waitFor({ timeout: 60_000 });
  return part;
}

const said = (text: string) => page.waitForSelector(`text=${text}`, { timeout: 30_000 });
const statusOf = async (id: string) => (await rowsOf(LEDGER, `REQ_ID = '${id}'`))[0].attributes.STATUS;

/** カードを枠へマウスでドラッグ（少しずつ動かす: ページはポインターの動きで枠を決める）。 */
async function dragTo(card: Locator, lane: Locator): Promise<void> {
  // 動かした後の読み直しが終わるまで、ボードはドラッグを受けない（遅い PC・CI で前の移動の読み直しが続いていることがある）
  await page.locator('.inputPart[data-part=request_board] button[aria-label="最新を取得"]:not([disabled])').waitFor();
  await card.scrollIntoViewIfNeeded();
  const a = (await card.boundingBox())!;
  const b = (await lane.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 40), { steps: 10 });
  await page.mouse.up();
}

const ring = [[139.85, 35.35], [139.9, 35.35], [139.9, 35.4], [139.85, 35.4], [139.85, 35.35]];
const req = (id: string, name: string, status: string, end = 5) => {
  const now = Date.now();
  return { attributes: { REQ_ID: id, REQ_NAME: name, REQUEST_GROUP: "第2班", CATEGORY: "臨時", ACHIEVE: "期間内1回", STATUS: status, START_AT: now - DAY,
    END_AT: now + end * DAY, PRIORITY: 300, BOOST: 0, KIND: "SAR", SATELLITES: "ASNARO-2", REQUESTER: "sato", CREATED_AT: now - DAY, UPDATED_AT: now - 3600_000 },
  geometry: { rings: [ring] } };
};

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
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("撮像依頼の有効・無効", () => {
  it("カードを枠へドラッグして承認・停止・再開・差し戻し、押すと詳細、ほかのパネルの選択で絞る", async () => {
    const group = (await rowsOf(GROUPS, "GROUP_NAME = '第2班'"))[0];
    await edit(GROUPS, { updates: [{ attributes: { OBJECTID: group.attributes.OBJECTID, COORDINATORS: "root" } }] });
    await edit(LEDGER, { adds: [req("E2E-B-1", "e2e 申請中", "申請中"), req("E2E-B-2", "e2e 有効", "有効"), req("E2E-B-3", "e2e 停止", "停止"),
      req("E2E-B-4", "e2e 差し戻す", "申請中"), req("E2E-B-5", "e2e 終わった停止", "停止", -2)] });
    try {
      const board = await addPart("request_board");
      const detail = await addPart("request_detail");
      const card = (id: string) => board.locator(`.requestCard[data-request=${id}]`);
      const lane = (k: string) => board.locator(`[data-lane=${k}]`).first();
      await card("E2E-B-1").waitFor({ timeout: 60_000 });
      await board.locator("text=まとめ役: 第2班").waitFor();
      // 枠: 申請中・有効・無効（期間の終わった停止は出さない）
      expect(await lane("draft").locator(".requestCard[data-request=E2E-B-1]").count()).toBe(1);
      expect(await lane("active").locator(".requestCard[data-request=E2E-B-2]").count()).toBe(1);
      expect(await lane("off").locator(".requestCard[data-request=E2E-B-3]").count()).toBe(1);
      expect(await card("E2E-B-5").count()).toBe(0);

      // 申請中 → 有効 = 承認
      await dragTo(card("E2E-B-1"), lane("active"));
      await said("有効へ: 1 件");
      expect(await statusOf("E2E-B-1")).toBe("有効");
      await lane("active").locator(".requestCard[data-request=E2E-B-1]").waitFor();
      // 有効 → 無効 = 停止、停止 → 有効 = 再開
      await dragTo(card("E2E-B-2"), lane("off"));
      await said("無効へ: 1 件");
      expect(await statusOf("E2E-B-2")).toBe("停止");
      await dragTo(card("E2E-B-3"), lane("active"));
      await lane("active").locator(".requestCard[data-request=E2E-B-3]").waitFor();
      expect(await statusOf("E2E-B-3")).toBe("有効");
      // 申請中 → 差し戻しの帯 = 差し戻し（理由を聞く）
      await dragTo(card("E2E-B-4"), board.locator(".returnedStrip"));
      const reason = page.locator("textarea[aria-label=差し戻しの理由]");
      await reason.fill("e2e 範囲が広すぎる");
      // 通らなければ、窓も打った理由もそのまま（わけが窓に出る）
      const move = /\/mikage\/input\/request_board\/move$/;
      await page.route(move, (r) => r.fulfill({ status: 400, json: { error: { code: 400, message: "e2e の失敗" } } }));
      await page.locator("[role=dialog] button:has-text('差し戻し')").click();
      await page.locator("[role=dialog]").getByText("e2e の失敗").waitFor({ timeout: 10_000 });
      expect(await reason.inputValue()).toBe("e2e 範囲が広すぎる");
      await page.unroute(move);
      // この 1 回の断りだけが記録に出る
      expect(errors.splice(0).filter((x) => !x.includes("400"))).toEqual([]);
      await page.locator("[role=dialog] button:has-text('差し戻し')").click();
      await reason.waitFor({ state: "detached" });
      await board.locator(".returnedStrip .requestCard[data-request=E2E-B-4]").waitFor();
      expect(await statusOf("E2E-B-4")).toBe("差し戻し");
      // 承認済みを申請中へは置けない（そのまま）
      await dragTo(card("E2E-B-1"), lane("draft"));
      await said("承認済みは申請中への変更不可");
      expect(await statusOf("E2E-B-1")).toBe("有効");
      const log = (await rowsOf(APPROVALS, "REQ_ID LIKE 'E2E-B-%'")).map((f) => `${f.attributes.REQ_ID} ${f.attributes.ACTION}`).sort();
      expect(log).toEqual(["E2E-B-1 承認", "E2E-B-2 停止", "E2E-B-3 再開", "E2E-B-4 差し戻し"]);

      // 押すと選択 → 詳細のパネルがその依頼に（差し戻しの理由と承認の記録）
      await card("E2E-B-4").click();
      await detail.locator(".requestDetail:has-text('e2e 差し戻す')").waitFor({ timeout: 30_000 });
      await detail.locator(".detailRecords:has-text('差し戻し')").waitFor();
      await detail.locator(".detailState:has-text('e2e 範囲が広すぎる')").waitFor();
      expect(await card("E2E-B-4").getAttribute("class")).toContain("ring-inset");
      await card("E2E-B-4").click();

      // ほかのパネルで選ぶとカードを絞る（同じデータの表で E2E-B-2 を選ぶ）
      const data = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.peek() as { panels: { kind: string; data: string }[] }).panels.find((x) => x.kind === "input")!.data);
      await page.evaluate((name) => {
        const d = (window as unknown as Win).__analysis.dash;
        d.putPanel({ id: "reqs", kind: "table", title: "依頼", x: 0, y: 20, w: 6, h: 6, lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null,
          build: null, data: name, link: "filter", text: `SELECT REQ_ID, REQ_NAME FROM "${name}" WHERE REQ_ID LIKE 'E2E-B-%' ORDER BY REQ_ID` });
      }, data);
      await settled();
      await page.evaluate(() => {
        const d = (window as unknown as Win).__analysis.dash;
        const p = (d.layout.peek() as { panels: { id: string }[] }).panels.find((x) => x.id === "reqs");
        d.selectRows(p, [1]);
      });
      await board.locator(".boardScope").waitFor();
      await card("E2E-B-1").waitFor({ state: "detached" });
      expect(await card("E2E-B-2").count()).toBe(1);
      await page.evaluate(() => (window as unknown as Win).__analysis.dash.clearSelection());
      await card("E2E-B-1").waitFor();

      // 運んでいる間に別の人が変えて読み直し、つかんだカードが別の枠へ移っても、離したところで終わる（次に押した枠へ動かさない）
      const ledger = (await rowsOf(LEDGER, "REQ_ID = 'E2E-B-1'"))[0].attributes;
      const from = (await card("E2E-B-1").boundingBox())!;
      await page.mouse.move(from.x + 30, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(from.x + 45, from.y + 14, { steps: 3 });
      await page.locator(".boardGhost").waitFor();
      await edit(LEDGER, { updates: [{ attributes: { OBJECTID: ledger.OBJECTID, STATUS: "停止", UPDATED_AT: Date.now() } }] });
      await page.evaluate(() => (document.querySelector('.inputPart[data-part=request_board] button[aria-label="最新を取得"]') as HTMLElement).click());
      await lane("off").locator(".requestCard[data-request=E2E-B-1]").waitFor();
      const outside = (await board.locator("text=まとめ役: 第2班").boundingBox())!;
      await page.mouse.move(outside.x + 20, outside.y + 5, { steps: 4 });
      await page.mouse.up();
      await card("E2E-B-3").hover();
      expect(await page.locator(".boardGhost").count()).toBe(0);
      await card("E2E-B-3").click();
      await page.waitForTimeout(500);
      expect([await statusOf("E2E-B-1"), await statusOf("E2E-B-3")]).toEqual(["停止", "有効"]);
      expect((await rowsOf(APPROVALS, "REQ_ID LIKE 'E2E-B-%'")).length).toBe(4);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    } finally {
      await removeWhere(LEDGER, "REQ_ID LIKE 'E2E-B-%'");
      await removeWhere(APPROVALS, "REQ_ID LIKE 'E2E-B-%'");
      await edit(GROUPS, { updates: [{ attributes: { OBJECTID: group.attributes.OBJECTID, COORDINATORS: null } }] });
    }
  });
});
