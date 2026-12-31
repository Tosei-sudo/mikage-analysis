// 基礎情報のカード・条件「組織」（ダッシュボードの部品 A18、2026-12-20）: 「パネルを追加 ▸ MIKAGE ▸ 基礎情報のカード ▸ …」で
// イベント・地域・建物・組織のカード（模擬サーバーのサンプル。イベントの紐付けはここで模擬サーバーへ足し、終わりに消す）、
// 条件「組織」で組織の木から選ぶと下の組織も。ページは読むだけ。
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
const EVENT_LINK = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services/Events/FeatureServer/1`;
/** サンプルのイベント「東京湾 船舶事故（サンプル）」（uuid.UUID(int=9000)）。 */
const EVENT = "00000000-0000-0000-0000-000000002328";
const SOURCE = "e2e基礎情報のカード";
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

/** 模擬サーバーへ直接（紐付けを足す・後片付け。ページは書かない）。 */
async function edit(op: "addFeatures" | "deleteFeatures", form: Record<string, string>): Promise<void> {
  const r = await fetch(`${EVENT_LINK}/${op}`, { method: "POST", body: new URLSearchParams({ ...form, f: "json" }) });
  if (!r.ok) throw new Error(`Events/1/${op}: ${r.status}`);
}

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Res = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Res;
  return Object.keys(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as Res);

beforeAll(async () => {
  const link = (type: string, item: string, label: string, t: number) => ({ attributes: { EVENT_ID: EVENT, ITEM_TYPE: type, ITEM_ID: item, ITEM_LABEL: label, ITEM_TIME: t, SOURCE } });
  await edit("deleteFeatures", { where: `SOURCE = '${SOURCE}'` });
  await edit("addFeatures", {
    features: JSON.stringify([
      link("image", "IMG-E2E-1", "OPTX1_20261214_0130", Date.UTC(2026, 11, 14, 1)), link("image", "IMG-E2E-2", "", Date.UTC(2026, 11, 15, 1)),
      link("observation", "OBS-E2E-1", "貨物船", Date.UTC(2026, 11, 16, 1)),
    ]),
  });
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.create([], []));
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  await edit("deleteFeatures", { where: `SOURCE = '${SOURCE}'` });
});


const cards = (id: string) => page.locator(`section[data-panel=${id}] .masterCard`);
const cardTitles = (id: string) => cards(id).locator(".cardTitle").allTextContents();
const panelOf = (title: string) => page.evaluate((t) => ((window as unknown as Win).__analysis.dash.layout.peek() as { panels: { id: string; title: string }[] }).panels.find((p) => p.title === t)?.id ?? "", title);

async function addCard(kind: string): Promise<string> {
  await page.click("#dashAddPanel");
  await page.click("#addMasterCard");
  await page.click(`#addMasterCard-${kind}`);
  const title = { event: "イベントのカード", area: "地域のカード", building: "建物のカード", org: "組織のカード" }[kind]!;
  await page.waitForFunction((t) => ((window as unknown as Win).__analysis.dash.layout.peek() as { panels: { title: string }[] }).panels.some((p) => p.title === t), title);
  const id = await panelOf(title);
  await page.waitForSelector(`section[data-panel=${id}] .masterCard`, { timeout: 60_000 });
  await settled();
  return id;
}

describe("基礎情報のカード", () => {
  it("イベント: 名前・種別・状態、紐付けた件数・最近の記録・範囲の絵", async () => {
    const id = await addCard("event");
    const r = await results();
    expect(r[id].error).toBeUndefined();
    const a = r[id].answer!;
    expect(a.rows.length).toBeGreaterThan(0);
    expect(a.columns).toEqual(expect.arrayContaining(["EVENT_ID", "名前", "紐付けた件数", "最近の記録", "SHAPE"]));
    expect((await cardTitles(id)).length).toBe(a.rows.length);
    // 足した紐付け: 種類ごとの件数（多い順）と、最近紐付けたもの（新しい順）
    const ev = a.rows.find((x) => x[a.columns.indexOf("EVENT_ID")] === EVENT)!;
    expect(JSON.parse(String(ev[a.columns.indexOf("紐付けた件数")]))).toEqual({ 画像: 2, 観測記録: 1 });
    const card = cards(id).filter({ hasText: "東京湾 船舶事故（サンプル）" }).first();
    expect(await card.locator(".cardCounts").innerText()).toMatch(/画像\s*2[\s\S]*観測記録\s*1/);
    expect((await card.locator(".cardRecent li").allTextContents()).map((x) => x.replace(/^[\d/ :-]+/, "").trim())).toEqual(["観測記録 貨物船", "画像 IMG-E2E-2", "画像 OPTX1_20261214_0130"]);
    // 1 枚だけのときは大きく（最近の記録は 5 件まで・小さな絵の代わりに地図）。地図を押しても、カードは選ばない
    const put = (tail: string) => page.evaluate(([i, x]) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.peek() as { panels: { id: string; text: string }[] }).panels.find((q) => q.id === i)!;
      d.putPanel({ ...p, text: x ? `${p.text}${x}` : p.text.replace(/ WHERE EVENT_ID = .*$/, "") });
    }, [id, tail]);
    await put(` WHERE EVENT_ID = '${EVENT}'`);
    await settled();
    const map = cards(id).locator(".miniMap");
    await map.waitFor();
    await map.click();
    await settled();
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.peek() as unknown[]).length)).toBe(0);
    await put("");
    await settled();
  });

  it("地域: 中の観測記録・撮像依頼の数と最近の観測記録。押すとその地名で選ぶ", async () => {
    const id = await addCard("area");
    const a = (await results())[id].answer!;
    const at = (c: string) => a.columns.indexOf(c);
    const yok = a.rows.find((x) => x[at("名前")] === "横須賀本港")!;
    const counts = JSON.parse(String(yok[at("紐付けた件数")])) as Record<string, number>;
    expect(Object.keys(counts)).toEqual(expect.arrayContaining(["観測記録", "撮像依頼", "建物"]));
    // 観測記録の数 = 地名の OBJECTID の記録（消したものを除く。ページの SQL で数え直す）
    const n = await page.evaluate(async () => {
      const a = await ((window as unknown as Win).__analysis as unknown as { sql: { query(l: string, t: string, p: object, o: object): Promise<{ rows: unknown[][] }> } }).sql.query("sql",
        "SELECT COUNT(*) FROM TBL_OBSERVATION o JOIN TBL_NAMED_AREA a ON o.NAMED_AREA_OBJECTID = a.OBJECTID WHERE a.NAME = '横須賀本港' AND o.DELETED_AT IS NULL", {}, { force: true });
      return Number(a.rows[0][0]);
    });
    expect(counts["観測記録"]).toBe(n);
    expect(JSON.parse(String(yok[at("最近の記録")])).length).toBe(Math.min(5, n));
    // 何枚もあるときはカードの右上に範囲と最近の記録の小さな絵
    expect(await page.locator(`section[data-panel=${id}] .cardSketch`).count()).toBeGreaterThan(0);
    await cards(id).filter({ hasText: "横須賀本港" }).first().click();
    await settled();
    const sel = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.peek() as { label: string; tuples: unknown[][] }[]).map((s) => [s.label, s.tuples]));
    expect(sel).toEqual([["横須賀本港", [[yok[at("NAMED_AREA_ID")]]]]]);
    await page.keyboard.press("Escape");
  });

  it("建物・組織: 建物は観測記録・変更記録などの数、組織は木の順で下の組織の紐付けも", async () => {
    const b = await addCard("building");
    expect((await results())[b].error).toBeUndefined();
    expect((await cardTitles(b)).length).toBeGreaterThan(0);
    const o = await addCard("org");
    const a = (await results())[o].answer!;
    expect(await cardTitles(o)).toEqual(["サンプル海軍", "第1支援群", "第2支援群", "サンプル造船"]);
    const top = JSON.parse(String(a.rows[0][a.columns.indexOf("紐付けた件数")])) as Record<string, number>;
    // サンプル海軍: 下の第1支援群（地名・建物）・第2支援群（個体）の紐付けと、下の組織 2
    expect(top).toEqual({ 個体: 1, 地名: 1, 建物: 1, 下の組織: 2 });
  });
});

describe("条件「組織」", () => {
  it("組織の木（下の組織も）で組織のカードを絞る。選んだ組織の名前が上の欄に", async () => {
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem].mikagePart:text-is('組織')");
    // 組織のデータがあれば組織の列（ORG_ID）で
    const data = await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const e = d.editorPanel.peek() as { data: string; selector: { mode: string; column: string; by: string } };
      return [e.data, e.selector.mode, e.selector.column, e.selector.by];
    });
    expect(data).toEqual(["組織のカード", "org", "ORG_ID", "org"]);
    expect(await page.inputValue("select[aria-label=組織の絞り込み方法]")).toBe("org");
    await page.click("#panelApply");
    const tree = page.locator(`section[data-panel][aria-label="組織"]`);
    // 組織台帳を読み終えるまでは組織 ID の値で（読み込み中の印）
    await tree.locator(".treeRow", { hasText: "サンプル海軍" }).first().waitFor({ timeout: 60_000 });
    await settled();
    // 木の順（上の組織の下に下の組織）。件数は組織のカードのデータの行（下の組織の分も）
    const rows = await tree.locator(".treeRow").evaluateAll((xs) => xs.map((r) => `${r.querySelector("button.min-w-0")!.firstChild?.textContent ?? ""} ${r.lastElementChild?.textContent ?? ""}`));
    expect(rows).toEqual(["サンプル海軍 3", "第1支援群 1", "第2支援群 1", "サンプル造船 1"]);
    await tree.locator("[role=checkbox][aria-label=第1支援群]").click();
    await settled();
    const o = await panelOf("組織のカード");
    expect(await cardTitles(o)).toEqual(["第1支援群"]);
    expect((await page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.peek() as { label: string }[]).map((s) => s.label)))).toEqual(["組織 = 第1支援群"]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
