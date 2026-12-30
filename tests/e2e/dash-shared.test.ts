// 共通の指標（2026-12-23 tsudo「2 つとも作る」）: 定義を書くのは MIKAGE（mikage/dashboards/metric-save…）。
// 管理者（root）と見るだけの人（suzuki、担当は観測者だけ）の 2 つの MIKAGE で、登録・パネルでの使い方・定義の変更と反映・印・同じ名前の置き換え・廃止・
// 前の版に戻す・読めないときを確かめる。足した依頼・指標・ダッシュボードは最後に消す（模擬サーバーのデータはほかの e2e と共有）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const REST = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services`;
const DAY = 86_400_000;
const RUN = "e2e共通の指標";
const servers: ChildProcess[] = [];
const errors: string[] = [];
const writes: string[] = [];
let browser: Browser;
/** 管理者・見るだけの人の画面。 */
let admin: Page;
let viewer: Page;

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
interface P { id: string; title: string; data?: string; text: string; number?: { value: string } }
interface L { panels: P[]; data: { name: string; text: string; shared?: { id: string; revision: number } }[]; metrics?: { name: string; expr: string; shared?: { id: string; revision: number } }[] }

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

async function openPage(user: string, ...more: string[]): Promise<Page> {
  const url = await start(user, ...more);
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashShared", { timeout: 30_000 });
  return page;
}

async function edit(layer: string, op: "addFeatures" | "deleteFeatures", form: Record<string, string>): Promise<void> {
  const r = await fetch(`${REST}/${layer}/${op}`, { method: "POST", body: new URLSearchParams({ ...form, f: "json" }) });
  if (!r.ok) throw new Error(`${layer}/${op}: ${r.status}`);
}
const clean = async () => {
  await edit("Requests/FeatureServer/1", "deleteFeatures", { where: `RUN_ID = '${RUN}'` });
  await edit("Dashboards/FeatureServer/3", "deleteFeatures", { where: "1=1" });
};

const layoutOf = (page: Page) => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as unknown) as Promise<L>;
const itemId = (page: Page) => page.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id);
/** パネルの数値（大きな字）。 */
const number = (page: Page, title: string) => page.locator("section[data-panel]", { hasText: title }).locator(".number").first().innerText();
const field = (label: string) => admin.locator(".sharedForm label", { hasText: label }).locator("input, textarea, select").first();
const back = (page: Page) => page.click(".sharedPage button:has-text('一覧'), .sharedPage button:has-text('に戻る')");
/** 確かめる窓のボタン。 */
const sure = (page: Page, label: string) => page.click(`dialog.modal button:has-text("${label}")`);
const saved = async (page: Page) => { await page.click("#dashSave"); await page.waitForSelector("#dashEdit", { timeout: 30_000 }); };
/** 「直近 30 日の値」。 */
const trial = (page: Page) => page.locator(".sharedValue").first();
const settledTrial = (page: Page, text: string) => expect.poll(() => trial(page).innerText().then((t) => t.replace(/\s+/g, " ")), { timeout: 30_000 }).toBe(text);
let board = "";

beforeAll(async () => {
  await clean();
  const now = Date.now();
  const row = (i: number, captured: string | null, result = "採用") => ({ attributes: { RUN_ID: RUN, REQ_ID: `R${i}`, REQ_NAME: `依頼${i}`, RESULT: result, CAPTURED: captured, TARGET_DATE: now - (i + 1) * DAY, RUN_DATE: now - (i + 2) * DAY, SATELLITE: i % 2 ? "OPT-X1" : "SAR-Y1", PRIORITY_OUT: "1", SYSTEM: "MOCK-OPT" } });
  // 採用 10 件（撮像済み 6・未撮像 2・結果待ち 2）と不採用 1 件 → 撮像率 6/8 = 75.0%、結果待ちも分母なら 60.0%
  await edit("Requests/FeatureServer/1", "addFeatures", { features: JSON.stringify([...Array<string>(6).fill("撮像済み"), "未撮像", "未撮像", null, null].map((c, i) => row(i, c)).concat(row(10, null, "不採用"))) });
  browser = await chromium.launch();
  [admin, viewer] = await Promise.all([openPage("root"), openPage("suzuki", "--roles", "OBSERVER")]);
});
afterAll(async () => {
  for (const page of [admin, viewer]) await page?.evaluate(async () => {
    const send = (body: unknown) => fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string; revision: number; mine: boolean }[] };
    for (const x of v.items) if (x.mine && x.title.startsWith("共通の試し")) await send({ id: x.id, revision: x.revision });
  }).catch(() => {});
  await browser?.close();
  for (const s of servers) s.kill();
  await clean();
});

describe("登録", () => {
  it("見るだけの人には、足す・変えるボタンがない", async () => {
    await viewer.click("#dashShared");
    await viewer.waitForSelector(".sharedPage");
    expect(await viewer.textContent(".sharedPage")).toContain("担当「管理者」の人が登録すると、ここに一覧");
    expect(await viewer.locator("#sharedAdd, .sharedFirst").count()).toBe(0);
    await back(viewer);
    await viewer.waitForSelector("#dashNew");
  });

  it("はじめの指標をまとめて登録。撮像率は、結果の出た採用の依頼が分母", async () => {
    await admin.click("#dashShared");
    await admin.click(".sharedFirst button");
    await admin.waitForSelector(".sharedForm", { timeout: 30_000 });
    expect(await admin.locator(".sharedItem").evaluateAll((a) => a.map((e) => e.getAttribute("data-shared")))).toEqual(expect.arrayContaining(["撮像率", "判読済みの割合", "可の割合", "平均の可視率"]));
    expect(await admin.locator(".sharedFirst").count()).toBe(0);
    await admin.click(".sharedItem[data-shared=撮像率]");
    await settledTrial(admin, "75.0%");
    expect(await admin.textContent(".sharedEffects")).toContain("元の記録 10 件");
    await admin.waitForSelector(".sharedEffects:has-text('まだ使っているところなし')", { timeout: 30_000 });
  });

  it("共通の指標を足す: 式の誤り・同じ名前は保存できない", async () => {
    await admin.click("#sharedAdd");
    await admin.click("[role=menuitem]:has-text('共通の指標（式）')");
    await field("名前").fill("撮像率");
    await field("式").fill("COUNT(*)");
    expect(await admin.textContent(".sharedProblem")).toContain("撮像率");
    expect(await admin.isDisabled("#sharedSave")).toBe(true);
    await field("名前").fill("採用の件数");
    await field("元のデータ").selectOption({ label: "採用した依頼" });
    await field("単位").fill("件");
    await field("説明").fill("採用した依頼の数");
    await settledTrial(admin, "10 件");
    await admin.click("#sharedSave");
    await admin.waitForSelector(".sharedItem[data-shared=採用の件数]");
    await back(admin);
  });
});

describe("ダッシュボードで使う", () => {
  it("「共通の指標…」からパネルを追加。値は同じで、題の横に「共通」の印", async () => {
    await admin.click("#dashNew");
    await admin.evaluate(() => (window as unknown as Win).__analysis.dash.setItemProps({ title: "共通の試し", shared: true }));
    await admin.click("#dashAddPanel");
    await admin.click("#addShared");
    await admin.click(".sharedPick[data-metric=撮像率]");
    await admin.waitForSelector("#panelApply");
    await admin.click("#panelApply");
    await expect.poll(() => number(admin, "撮像率"), { timeout: 30_000 }).toContain("75.0");
    const l = await layoutOf(admin);
    expect(l.metrics).toMatchObject([{ name: "撮像率", shared: { id: "DM-00000001", revision: 1 } }]);
    expect(l.data).toMatchObject([{ name: "採用した依頼", shared: { id: "DM-000000D1", revision: 1 } }]);
    expect(await admin.locator("section[data-panel] .sharedBadge").count()).toBe(1);
  });

  it("「値」の選択に、共通の指標と集計が分かれて並ぶ。選ぶとその指標が入る", async () => {
    await admin.click("section[data-panel] [aria-label*='の操作']");
    await admin.click("[role=menuitem]:has-text('複製')");
    await expect.poll(() => admin.locator("section[data-panel]").count()).toBe(2);
    await admin.locator("section[data-panel]").nth(1).locator("[aria-label*='の操作']").click();
    await admin.click("[role=menuitem]:has-text('編集')");
    await admin.waitForSelector("#panelApply");
    const select = admin.locator("select", { has: admin.locator("optgroup[label=共通の指標]") }).first();
    expect(await select.locator("optgroup").evaluateAll((a) => a.map((x) => (x as HTMLOptGroupElement).label))).toEqual(["共通の指標", "集計"]);
    await select.selectOption({ label: "採用の件数（件）" });
    await admin.fill("[aria-label=題]", "採用の数");
    await admin.click("#panelApply");
    await expect.poll(() => number(admin, "採用の数"), { timeout: 30_000 }).toContain("10");
    expect((await layoutOf(admin)).metrics!.map((m) => m.name)).toEqual(["撮像率", "採用の件数"]);
    await saved(admin);
    board = await itemId(admin);
  });

  it("見るだけの人も同じ値。ⓘ に説明と版", async () => {
    await viewer.evaluate((id) => (window as unknown as Win).__analysis.dash.open(id), board);
    await expect.poll(() => number(viewer, "撮像率"), { timeout: 30_000 }).toContain("75.0");
    await viewer.locator("section[data-panel]", { hasText: "撮像率" }).locator(".panelInfo").click();
    const info = await viewer.textContent(".sharedInfo");
    expect(info).toContain("共通の指標・版 1");
    expect(info).toContain("結果待ちは数えない");
    expect(await viewer.locator(".sharedChange").count()).toBe(0);
    await viewer.keyboard.press("Escape");
  });

  it("共通の指標と同じ名前は、このダッシュボードだけの指標に付けられない", async () => {
    await admin.click("#dashEdit");
    await admin.click("#dashMore");
    await admin.click("#dashMetrics");
    await admin.waitForSelector(".metric");
    expect(await admin.locator(".metric").count()).toBe(2);
    expect(await admin.locator(".metric textarea").count()).toBe(0); // 共通の指標の式はここでは変えられない
    await admin.click("[role=dialog] button:has-text('指標を追加')");
    await admin.fill("[aria-label=指標の名前]", "可の割合");
    await admin.fill("[aria-label=指標の式]", "COUNT(*)");
    expect(await admin.locator(".metric").last().innerText()).toContain("共通の指標と同じ名前");
    expect(await admin.isDisabled("#metricsApply")).toBe(true);
    await admin.fill("[aria-label=指標の名前]", "自分の数");
    expect(await admin.isDisabled("#metricsApply")).toBe(false);
    await admin.click("[role=dialog] button:has-text('やめる')");
    await admin.click("button:has-text('やめる')");
    await admin.waitForSelector("#dashEdit");
  });
});

describe("定義の変更", () => {
  it("保存する前に、値の前と後・使っているダッシュボードが出る。理由がないと保存できない", async () => {
    await admin.locator("section[data-panel]", { hasText: "撮像率" }).locator(".panelInfo").click();
    await admin.click(".sharedInfo button:has-text('式と変更履歴を見る')");
    await admin.waitForSelector(".sharedHistory article[data-revision='1']");
    await admin.click(".sharedHistory button:has-text('今の定義')");
    await settledTrial(admin, "75.0%");
    await expect.poll(() => admin.locator(".sharedEffects [data-board]").allInnerTexts(), { timeout: 30_000 }).toHaveLength(1);
    expect(await admin.innerText(".sharedEffects [data-board='共通の試し']")).toContain("撮像率");
    // 結果待ちも分母に
    await field("式").fill(`SUM(CASE WHEN "CAPTURED" = '撮像済み' THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0)`);
    await settledTrial(admin, "75.0% 60.0%");
    expect(await admin.textContent(".sharedEffects h3")).toBe("保存すると変わるもの");
    expect(await admin.textContent(".sharedProblem")).toContain("理由");
    expect(await admin.isDisabled("#sharedSave")).toBe(true);
    await field("変更の理由").fill("結果待ちも数える");
    expect(await admin.innerText("#sharedSave")).toBe("1 つのダッシュボードに反映して保存");
  });

  it("書きかけで戻ろうとすると確かめる", async () => {
    await back(admin);
    await sure(admin, "取消");
    expect(await admin.locator(".sharedForm").count()).toBe(1);
  });

  it("保存すると、開いているダッシュボードにも、ほかの人にも反映。30 日の間は印と ⓘ で知らせる", async () => {
    await admin.click("#sharedSave");
    await expect.poll(() => admin.innerText(".sharedForm")).toContain("版 2");
    await back(admin);
    await expect.poll(() => number(admin, "撮像率"), { timeout: 30_000 }).toContain("60.0");
    // 見るだけの人は「更新」で
    await viewer.click("button:has-text('更新')");
    await expect.poll(() => number(viewer, "撮像率"), { timeout: 30_000 }).toContain("60.0");
    const panel = viewer.locator("section[data-panel]", { hasText: "撮像率" });
    expect(await panel.locator(".sharedNews").count()).toBe(1);
    await panel.locator(".panelInfo").click();
    const text = await viewer.innerText(".sharedChange");
    expect(text).toContain("定義を変更（root）: 結果待ちも数える");
    expect(text).toContain("75.0% → 60.0%");
    await viewer.keyboard.press("Escape");
    // 式を変えただけなので、ダッシュボードの版は変わらない
    expect(await viewer.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { revision: number }).revision)).toBe(1);
  });

  it("見るだけの人は式と履歴を見るだけ", async () => {
    await viewer.locator("section[data-panel]", { hasText: "撮像率" }).locator(".panelInfo").click();
    await viewer.click(".sharedInfo button:has-text('式と変更履歴を見る')");
    await viewer.waitForSelector(".sharedHistory article[data-revision='2']");
    expect(await viewer.innerText(".sharedHistory article[data-revision='2']")).toContain("式を変更。理由: 結果待ちも数える");
    expect(await viewer.locator(".sharedHistory button:has-text('この版に戻す')").count()).toBe(0);
    await viewer.click(".sharedHistory button:has-text('今の定義')");
    expect(await viewer.locator("#sharedSave").count()).toBe(0);
    expect(await viewer.locator(".sharedForm textarea:not([readonly])").count()).toBe(0);
    await back(viewer);
  });

  it("前の版に戻す", async () => {
    await admin.locator("section[data-panel]", { hasText: "撮像率" }).locator(".panelInfo").click();
    await admin.click(".sharedInfo button:has-text('式と変更履歴を見る')");
    await admin.click(".sharedHistory article[data-revision='1'] button:has-text('この版に戻す')");
    await settledTrial(admin, "60.0% 75.0%");
    await admin.click("#sharedSave");
    await expect.poll(() => admin.innerText(".sharedForm")).toContain("版 3");
    await back(admin);
    await expect.poll(() => number(admin, "撮像率"), { timeout: 30_000 }).toContain("75.0");
  });

  it("定義を読み直している間に選んだものは、読み終わってもそのまま", async () => {
    await admin.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    const slow = async (route: Route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); };
    await admin.route("**/mikage/dashboards/metrics", slow);
    const read = admin.waitForResponse("**/mikage/dashboards/metrics");
    await admin.click("#dashShared");
    await admin.click(".sharedData[data-shared=採用した依頼]");
    await read;
    await admin.waitForTimeout(300);
    expect(await admin.locator(".sharedForm label", { hasText: "SQL" }).count()).toBe(1); // 指標の欄に変わっていない
    await admin.unroute("**/mikage/dashboards/metrics", slow);
    await back(admin);
  });

  it("元のデータの SQL を変えると、それを使う指標ごとに前と後", async () => {
    await admin.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    await admin.click("#dashShared");
    await admin.click(".sharedData[data-shared=採用した依頼]");
    await settledTrial(admin, "10 件"); // 指標「採用の件数」
    expect(await admin.locator(".sharedValue").count()).toBe(2);
    await field("SQL").fill(`SELECT * FROM TBL_REQUEST_HISTORY WHERE "RESULT" = '採用' AND "SATELLITE" = 'SAR-Y1'`);
    // 偶数番の 5 件: 撮像済み 3・未撮像 1・結果待ち 1
    await settledTrial(admin, "10 件 5 件");
    expect((await admin.locator(".sharedValue").nth(1).innerText()).replace(/\s+/g, " ")).toBe("75.0% 75.0%");
    await admin.click(".sharedForm button:has-text('やめる')");
    expect(await admin.locator(".sharedDiff").count()).toBe(0);
  });

  it("廃止: 使っているパネルはそのまま動き、新しくは選べない", async () => {
    await admin.click(".sharedItem[data-shared=採用の件数]");
    await admin.click(".sharedForm button:has-text('廃止にする')");
    await field("変更の理由").fill("使わない");
    await admin.click("#sharedSave");
    await admin.waitForSelector(".sharedForm:has-text('版 2')");
    await back(admin);
    await admin.evaluate((id) => (window as unknown as Win).__analysis.dash.open(id), board);
    await expect.poll(() => number(admin, "採用の数"), { timeout: 30_000 }).toContain("10");
    await admin.click("#dashEdit");
    await admin.click("#dashAddPanel");
    await admin.click("#addShared");
    await admin.waitForSelector(".sharedPick");
    expect(await admin.locator(".sharedPick[data-metric=採用の件数]").count()).toBe(0);
    await admin.click("[role=dialog] button:has-text('やめる')");
    await admin.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
  });
});

describe("同じ名前で式が違うもの", () => {
  it("一覧に出て、作成者は「共通に置き換える」。ほかの人にはコメントで連絡", async () => {
    const make = (page: Page, title: string) => page.evaluate(async (title) => {
      const d = (window as unknown as Win).__analysis.dash;
      const panel = { ...(d.blankPanel("number") as object), id: "p1", title: "率", w: 4, h: 3, data: "履歴", link: "filter", build: { group: "", time: "", measure: "count", of: "", split: "", metric: "撮像率" }, text: 'SELECT 指標(撮像率) AS "撮像率" FROM "履歴"' };
      const layout = { format: "mikage-dashboard", version: 1, panels: [panel], data: [{ name: "履歴", lang: "sql", text: "SELECT * FROM TBL_REQUEST_HISTORY", key: "OBJECTID", time: "TARGET_DATE" }], links: [], period: "30d",
        metrics: [{ name: "撮像率", data: "履歴", expr: "SUM(CASE WHEN CAPTURED = '撮像済み' THEN 1 ELSE 0 END) * 100.0 / COUNT(*)", unit: "%", digits: 1, note: "" }] };
      const r = await fetch("mikage/dashboards/save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, shared: true, layout }) });
      if (!r.ok) throw new Error(await r.text());
    }, title);
    await make(admin, "共通の試し（自分の式）");
    await make(viewer, "共通の試し（観測者の式）");
    await admin.click("#dashShared");
    await admin.waitForSelector(".sharedClash", { timeout: 30_000 });
    expect(await admin.innerText(".sharedClash")).toContain("2 件");
    await admin.click(".sharedClash button");
    const own = admin.locator("[data-clash='共通の試し（自分の式）']");
    expect(await own.innerText()).toContain("式が違う");
    await own.locator("button:has-text('共通に置き換える')").click();
    await sure(admin, "置き換え");
    await own.waitFor({ state: "detached", timeout: 30_000 });
    const others = admin.locator("[data-clash='共通の試し（観測者の式）']");
    await others.locator("button:has-text('作成者にコメントで連絡')").click();
    await others.locator("button:has-text('連絡済み')").waitFor({ timeout: 30_000 });
    await back(admin);
  });

  it("置き換えたものは、共通の定義の値で動く", async () => {
    await admin.evaluate(async () => {
      const d = (window as unknown as Win).__analysis.dash;
      const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string }[] };
      d.close(true);
      await d.open(v.items.find((x) => x.title === "共通の試し（自分の式）")!.id);
    });
    await expect.poll(() => number(admin, "率"), { timeout: 30_000 }).toContain("75.0");
    expect((await layoutOf(admin)).metrics).toMatchObject([{ name: "撮像率", shared: { id: "DM-00000001", revision: 3 } }]);
  });
});

describe("読めないとき・テンプレート", () => {
  it("定義を読めないときは、控えで計算して画面に出す", async () => {
    const lost = (route: Route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "表を読めない" }) });
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    await page.route("**/mikage/dashboards/metrics", lost);
    await page.goto(`${new URL(viewer.url()).origin}/`);
    await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
    await toView(page, "#viewDashboard");
    await page.waitForSelector("#dashNew");
    await page.evaluate((id) => (window as unknown as Win).__analysis.dash.open(id), board);
    await expect.poll(() => number(page, "撮像率"), { timeout: 30_000 }).toContain("75.0");
    expect(await page.innerText("body")).toContain("最後に読んだ定義で計算");
    await page.close();
  });

  it("テンプレート「撮像率」は、登録してある共通の指標で作る", async () => {
    await admin.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
    await admin.click("#dashTemplates");
    await admin.click("[data-template=captureRate]");
    await admin.waitForSelector("section[data-panel] .sharedBadge", { timeout: 60_000 });
    expect((await layoutOf(admin)).metrics).toMatchObject([{ name: "撮像率", shared: { id: "DM-00000001" } }]);
    await admin.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
  });

  it("ページは ArcGIS へ書かない・誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
