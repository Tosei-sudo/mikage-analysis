// ダッシュボードの高度な 10 項目（第 4 弾）: 言葉で作る（MIKAGE の窓口の --words の決まった答え）・計算した指標・前の期間と比べる・
// いつもと違うに印・目標と見通し・しきい値で知らせ・ドリルダウンとドリルスルー・期間の再生・空間の集計と地名の色分け地図・全体を書き出す。
// データは日付を今日から数えて作る（模擬サーバーの記録の日付によらない。日付は UTC でそろえる）。
// グラフの印の位置（chartReady・markPoint）は棒の系列で読む（折れ線は印ごとの位置を持たない）。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { chartReady, markPoint } from "./chart";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
let url = "";
const errors: string[] = [];
const writes: string[] = [];
const tmp = mkdtempSync(join(tmpdir(), "mikage-dash4-"));

/** 言葉で作るの答え（問い → SQL。2 つあれば 2 つ目は誤りを伝えて書き直したもの）。 */
const WORDS = {
  "種類ごとの観測記録の数を棒グラフで": "SELECT KIND AS 種類, COUNT(*) AS 件数 FROM TBL_OBSERVATION GROUP BY 1 ORDER BY 2 DESC",
  "観測記録は何件": ["SELECT COUNT(NOPE) AS 件数 FROM TBL_OBSERVATION", "SELECT COUNT(*) AS 件数 FROM TBL_OBSERVATION"],
};

function start(): Promise<string> {
  const words = join(tmp, "words.json");
  writeFileSync(words, JSON.stringify(WORDS), "utf8");
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), "--words", words, "--time-zone", "utc"], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Dash = Record<string, { value: unknown; peek?: () => unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash; mikage: { words: boolean } } };
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] }; prev?: { how: string; why?: string; answer?: { rows: unknown[][] } } }>;

async function ready(p: Page): Promise<void> {
  await p.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
}

async function settled(p: Page): Promise<void> {
  await p.waitForFunction(() => {
    const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
    return Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
  }, null, { timeout: 60_000 });
}

const result = (id: string) => page.evaluate((id) => {
  const r = ((window as unknown as Win).__analysis.dash.results.value as R)[id];
  return r ? { state: r.state, error: r.error ?? "", columns: r.answer?.columns ?? [], rows: r.answer?.rows ?? [], prev: r.prev ? { how: r.prev.how, why: r.prev.why ?? "", rows: r.prev.answer?.rows ?? [] } : null } : null;
}, id);

/** パネルを入れる（足りないところは既定）。 */
async function put(p: Record<string, unknown>): Promise<void> {
  await page.evaluate((p) => {
    const d = (window as unknown as Win).__analysis.dash;
    const blank = d.blankPanel(p.kind) as Record<string, unknown>;
    d.putPanel({ ...blank, ...p });
  }, p);
}

// 記録: 今日から 400 日前まで 1 日 2 件（種類 3 つ・完了の印・位置）。地域: 面 3 つ（C には記録なし）
const RECORDS = `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 799)
SELECT i AS ID, date('now', '-' || (i / 2) || ' days') AS DAY,
  CASE i % 4 WHEN 1 THEN '車' WHEN 2 THEN '航空機' ELSE '船' END AS KIND,
  CASE WHEN i % 5 = 0 THEN 1 ELSE 0 END AS DONE,
  139.705 + (i % 10) * 0.01 AS LON, 35.605 + (i % 3) * 0.01 AS LAT FROM n`;
const AREAS = `SELECT 'A' AS NAME, 'POLYGON ((139.70 35.60, 139.75 35.60, 139.75 35.64, 139.70 35.64, 139.70 35.60))' AS SHAPE
UNION ALL SELECT 'B', 'POLYGON ((139.75 35.60, 139.80 35.60, 139.80 35.64, 139.75 35.64, 139.75 35.60))'
UNION ALL SELECT 'C', 'POLYGON ((140.50 36.50, 140.60 36.50, 140.60 36.60, 140.50 36.60, 140.50 36.50))'`;

beforeAll(async () => {
  url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const write = notARead(r);
    if (write) writes.push(write);
  });
  await page.goto(url);
  await ready(page);
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
  await page.evaluate(([records, areas]) => {
    const d = (window as unknown as Win).__analysis.dash;
    d.setDataDefs([
      { name: "記録", lang: "sql", text: records, key: "ID", time: "DAY" },
      { name: "地域", lang: "sql", text: areas, key: "NAME", time: "-" },
    ], []);
  }, [RECORDS, AREAS]);
  await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).filter((x) => x.state === "done").length === 2, null, { timeout: 60_000 });
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("ダッシュボード（第 4 弾）", () => {
  it("言葉で作る: MIKAGE の生成 AI が書いた SQL を実行して、見せ方を選んで置く（誤りは 1 度だけ伝えて書き直させる）", async () => {
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.mikage.words)).toBe(true);
    await page.click("#dashAddPanel");
    await page.click("#dashWords");
    await page.fill("#wordsText", "種類ごとの観測記録の数を棒グラフで");
    await page.click("#wordsMake");
    await page.waitForSelector(".wordsMade", { timeout: 60_000 });
    expect(await page.textContent(".wordsMade")).toContain("グラフ");
    await page.click("#wordsPut");
    const made = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; kind: string; title: string; note?: string; chart?: { kind: string } }[] }).panels.at(-1)!);
    expect(made).toMatchObject({ kind: "chart", title: "種類ごとの観測記録の数", chart: { kind: "bar" } });
    expect(made.note).toContain("言葉で作成");
    await chartReady(page, `section[data-panel=${made.id}]`);
    // 1 回目の SQL が誤り → 誤りを伝えて書き直し → 1 行 1 数は数値
    await page.click("#dashAddPanel");
    await page.click("#dashWords");
    await page.fill("#wordsText", "観測記録は何件");
    await page.click("#wordsMake");
    await page.waitForSelector(".wordsMade", { timeout: 60_000 });
    expect(await page.textContent(".wordsMade")).toContain("再作成");
    expect(await page.textContent(".wordsMade")).toContain("数値");
    await page.click("#wordsPut");
    // 答えのない問いは、そのわけ
    await page.click("#dashAddPanel");
    await page.click("#dashWords");
    await page.fill("#wordsText", "明日の天気");
    await page.click("#wordsMake");
    await page.waitForSelector("[role=dialog] .box.bad", { timeout: 60_000 });
    expect(await page.textContent("[role=dialog] .box.bad")).toContain("回答不可");
    await page.click("[role=dialog] button:has-text('閉じる')");
    // 言葉のパネルは片付ける（下のテストのパネルだけに）
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      for (const p of (d.layout.value as { panels: { id: string }[] }).panels) d.removePanel(p.id);
    });
  });

  it("ミカゲと話す（表示の部品）: 質問の答えを数・グラフで出し、パネルとして残す", async () => {
    // 「パネルを追加 ▸ MIKAGE の表示: 見せ方」から
    await page.click("#dashAddPanel");
    await page.click("#addView-talk");
    const talk = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; kind: string; view?: { part: string } }[] }).panels.at(-1)!);
    expect(talk).toMatchObject({ kind: "view", view: { part: "talk" } });
    const box = `section[data-panel="${talk.id}"]`;
    // グラフ（言葉に書いた形）
    await page.fill(`${box} .talkText`, "種類ごとの観測記録の数を棒グラフで");
    await page.press(`${box} .talkText`, "Enter");
    await page.waitForSelector(`${box} .talkAnswer .talkChart canvas`, { timeout: 60_000 });
    expect(await page.textContent(`${box} .talkAnswer`)).toContain("種類ごとの観測記録の数");
    // 1 回目の SQL が誤り → 書き直し → 1 行 1 数は数
    await page.fill(`${box} .talkText`, "観測記録は何件");
    await page.click(`${box} .talkSend`);
    await page.waitForSelector(`${box} .talkTurn:nth-child(2) .talkNumber`, { timeout: 60_000 });
    const second = await page.textContent(`${box} .talkTurn:nth-child(2)`);
    expect(second).toContain("再作成");
    // 答えのない問いは、そのわけ
    await page.fill(`${box} .talkText`, "明日の天気");
    await page.press(`${box} .talkText`, "Enter");
    await page.waitForSelector(`${box} .talkTurn:nth-child(3) .box.bad`, { timeout: 60_000 });
    expect(await page.textContent(`${box} .talkTurn:nth-child(3) .box.bad`)).toContain("回答不可");
    // 2 つ目の答え（数）をパネルとして残す
    await page.click(`${box} .talkTurn:nth-child(2) .talkKeep`);
    const kept = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; kind: string; note?: string; text: string }[] }).panels.at(-1)!);
    expect(kept).toMatchObject({ kind: "number", text: "SELECT COUNT(*) AS 件数 FROM TBL_OBSERVATION" });
    expect(kept.note).toContain("言葉で作成");
    expect(await page.textContent(`${box} .talkTurn:nth-child(2) .talkKeep`)).toBe("追加済み");
    await settled(page);
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      for (const p of (d.layout.value as { panels: { id: string }[] }).panels) d.removePanel(p.id);
    });
  });

  it("計算した指標: 名前を付けた式を値に選ぶ。名前を変えると使っているパネルも", async () => {
    await page.click("#dashMore");
    await page.click("#dashMetrics");
    await page.click("[role=dialog] button:has-text('指標を追加')");
    await page.fill("[role=dialog] input[aria-label=指標の名前]", "完了率");
    await page.fill("[role=dialog] textarea[aria-label=指標の式]", "AVG(DONE) * 100.0");
    await page.fill("[role=dialog] input[aria-label=単位]", "%");
    await page.click("[role=dialog] button:has-text('試しに実行')");
    await page.waitForSelector("[role=dialog] .note:has-text('現在の値: 20')");
    await page.click("#metricsApply");
    // グラフ: 種類ごとの完了率（編集の窓で「値」に指標）
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('グラフ')");
    await page.selectOption("select[aria-label=元のデータ]", "記録");
    await page.selectOption("select[aria-label=項目の列]", "KIND");
    await page.selectOption("select[aria-label=集計]", "指標:完了率");
    await page.fill("input[aria-label=題]", "種類ごとの完了率");
    await page.click("#panelApply");
    await settled(page);
    const id = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string }[] }).panels.at(-1)!.id);
    const r = await result(id);
    expect(r?.columns).toEqual(["KIND", "完了率"]);
    expect(r!.rows.reduce((s, x) => s + Number(x[1]), 0) / 3).toBeCloseTo(20, 0);
    // 名前を変える → パネルの値も
    await page.click("#dashMore");
    await page.click("#dashMetrics");
    await page.fill("[role=dialog] input[aria-label=指標の名前]", "達成率");
    await page.click("#metricsApply");
    await settled(page);
    expect(await page.evaluate((id) => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; build: { metric?: string } }[] }).panels.find((p) => p.id === id)!.build.metric, id)).toBe("達成率");
    expect((await result(id))?.columns).toEqual(["KIND", "達成率"]);
    // 使っている指標を消す → パネルに理由。「⋯」のメニューは開き、直せる（ページは白くならない）
    await page.click("#dashMore");
    await page.click("#dashMetrics");
    await page.click("[role=dialog] button[aria-label='指標「達成率」を削除']");
    await page.click("#metricsApply");
    await settled(page);
    expect(await page.textContent(`section[data-panel=${id}]`)).toContain("指標「達成率」なし");
    await page.click("button[aria-label='パネル「種類ごとの完了率」の操作']");
    await page.waitForSelector("[role=menuitem]:has-text('編集…')");
    expect(await page.locator("[role=menuitem]:has-text('SQL で開く')").count()).toBe(0);
    await page.keyboard.press("Escape");
    // 衛星カタログを読めたときの問い直しも、このパネルで止まらない
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.reachLoaded());
    await page.evaluate((id) => (window as unknown as Win).__analysis.dash.removePanel(id), id);
  });

  it("前の期間と比べる: 数値は前の年の値と増減、グラフは前の年を並べる。期間なしはそのわけ", async () => {
    await put({ id: "c1", kind: "number", title: "この 30 日", x: 0, y: 0, w: 3, h: 2, data: "記録", build: { group: "", time: "", measure: "count", of: "", split: "" }, number: { value: "", reference: "", unit: "件" }, compare: "prev" });
    await put({ id: "c2", kind: "chart", title: "日ごと", x: 3, y: 0, w: 6, h: 4, data: "記録", build: { group: "DAY", time: "day", measure: "count", of: "", split: "" }, chart: { kind: "bar", x: "DAY", ys: ["件数"], color: "" }, compare: "year" });
    await settled(page);
    expect((await result("c1"))?.prev?.why).toContain("期間の選択が必要");
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.setPeriod("30d"));
    await settled(page);
    await page.waitForFunction(() => Boolean(((window as unknown as Win).__analysis.dash.results.value as R).c1?.prev?.answer), null, { timeout: 30_000 });
    const n = await result("c1");
    expect(Number(n?.rows[0][0])).toBe(60);
    expect(Number(n?.prev?.rows[0][0])).toBe(60);
    expect(await page.textContent("section[data-panel=c1] .compareLine")).toContain("前の期間 60 件 → ± 0");
    const c = await result("c2");
    expect(c?.prev?.how).toBe("year");
    // 並べた系列（今の 30 日に前の年の同じ日。400 日前までなので値あり）
    await chartReady(page, "section[data-panel=c2]", "v1", 0);
    expect(c?.prev?.rows.length).toBe(30);
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.setPeriod(""));
    await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.removePanel("c1"); d.removePanel("c2"); });
  });

  it("目標と見通し・しきい値で知らせ（上の帯と縁の色）", async () => {
    await put({ id: "g1", kind: "goal", title: "今年度の上限", x: 0, y: 0, w: 4, h: 4, data: "記録", build: { group: "", time: "", measure: "count", of: "", split: "" },
      goal: { kind: "limit", time: "DAY", value: "", target: 100, targetColumn: "", span: "fiscal", method: "linear", unit: "件", digits: 0 } });
    await settled(page);
    await page.waitForSelector("section[data-panel=g1] .goalWords");
    expect(await page.textContent("section[data-panel=g1]")).toContain("上限 100 件");
    expect(await page.getAttribute("section[data-panel=g1] .goalWords", "class")).toContain("text-destructive");
    // 知らせ: 見通しが上限の 100% 超え → 赤の帯と縁
    await page.click("#dashMore");
    await page.click("#dashAlerts");
    await page.click("[role=dialog] button:has-text('通知を追加')");
    await page.selectOption("[role=dialog] select[aria-label=確認するパネル]", "g1");
    await page.selectOption("[role=dialog] select[aria-label=確認する値]", "projected");
    await page.fill("[role=dialog] input[aria-label=しきい値]", "100");
    await page.selectOption("[role=dialog] select[aria-label=通知の強さ]", "bad");
    await page.fill("[role=dialog] input[aria-label=通知の文]", "上限を超える見通し（{値}%）");
    await page.click("#alertsApply");
    await page.waitForSelector(".dashAlerts[role=alert]");
    expect(await page.textContent(".dashAlerts")).toContain("上限を超える見通し");
    expect(await page.getAttribute("section[data-panel=g1]", "data-alert")).toBe("bad");
    expect(await page.title()).toMatch(/^⚠ /);
    await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.setAdvanced({ alerts: [] }); d.removePanel("g1"); });
    await page.waitForFunction(() => !document.querySelector(".dashAlerts"));
  });

  it("ドリルダウン（年 → 月 → 日、パンくずで戻る）とドリルスルー（押した値で別のダッシュボード、戻る）", async () => {
    await put({ id: "d1", kind: "chart", title: "年ごと", x: 0, y: 0, w: 6, h: 4, data: "記録", build: { group: "DAY", time: "year", measure: "count", of: "", split: "" },
      chart: { kind: "bar", x: "DAY", ys: ["件数"], color: "" }, drill: { levels: [{ column: "DAY", time: "month" }, { column: "DAY", time: "day" }] } });
    await settled(page);
    await chartReady(page, "section[data-panel=d1]");
    const counts = (await result("d1"))!.rows;
    const years = counts.map((r) => String(r[0]));
    // 件数のいちばん多い年を押す（年の初めは今年の棒が 2 ピクセルほどしかなく、押しそこねる）
    const most = counts.reduce((m, r, k) => (Number(r[1]) > Number(counts[m]![1]) ? k : m), 0);
    const year = years[most]!;
    const at = await markPoint(page, "section[data-panel=d1]", "v0", most);
    await page.mouse.click(at.x, at.y, { button: "right" });
    await page.click(`[role=menuitem]:has-text('「${year}」の内訳を表示')`);
    await settled(page);
    const months = (await result("d1"))!.rows.map((r) => String(r[0]));
    expect(months.every((m) => m.startsWith(`${year}-`) && m.length === 7)).toBe(true);
    expect(await page.textContent("section[data-panel=d1] .drillCrumbs")).toBe(`全体${year} 年`);
    await page.click("section[data-panel=d1] .drillCrumbs button:has-text('全体')");
    await settled(page);
    expect((await result("d1"))!.rows.map((r) => String(r[0]))).toEqual(years);
    // ドリルスルー: 保存して、別のダッシュボード（:種類 で絞る）を作り、そこへ
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    const from = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.item.value as { id: string }).id);
    const to = await page.evaluate(async () => {
      const d = (window as unknown as Win).__analysis.dash;
      await d.create();
      d.putPanel({ ...(d.blankPanel("number") as object), id: "k1", title: "その種類", data: "", build: null, text: "SELECT COUNT(*) AS 件数 FROM TBL_OBSERVATION WHERE (:種類 = '' OR KIND = :種類)" });
      d.setItemProps({ title: "種類の詳しく" });
      await d.saveNow();
      return (d.item.value as { id: string }).id;
    });
    await page.evaluate(async ([from, to]) => {
      const d = (window as unknown as Win).__analysis.dash;
      await d.loadList();
      await d.open(from);
      d.startEdit();
      const p = (d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "d1")!;
      d.putPanel({ ...p, through: { dashboard: to, param: "種類", column: "", label: "" } });
      await d.saveNow();
    }, [from, to]);
    await settled(page);
    await chartReady(page, "section[data-panel=d1]");
    const at2 = await markPoint(page, "section[data-panel=d1]", "v0", 0);
    await page.mouse.click(at2.x, at2.y, { button: "right" });
    await page.click("[role=menuitem]:has-text('「種類の詳しく」で開く')");
    await page.waitForFunction((to) => ((window as unknown as Win).__analysis.dash.item.value as { id: string } | null)?.id === to, to, { timeout: 30_000 });
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.dash.values.value as Record<string, string>)["種類"])).toBe(years[0]);
    await page.click(".backThrough");
    await page.waitForFunction((from) => ((window as unknown as Win).__analysis.dash.item.value as { id: string } | null)?.id === from, from, { timeout: 30_000 });
    expect(await page.locator(".backThrough").count()).toBe(0);
  });

  it("期間の再生: 1 か月ずつ進めて、パネルが一緒に動く", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.startEdit();
      d.putPanel({ ...(d.blankPanel("number") as object), id: "m1", title: "件数", data: "記録", build: { group: "", time: "", measure: "count", of: "", split: "" } });
      d.setAdvanced({ timebar: { step: "month", cumulative: false, ms: 500 } });
    });
    await page.waitForSelector(".dashTime input.timeRange");
    await settled(page);
    const steps = Number(await page.getAttribute(".dashTime input.timeRange", "max")) + 1;
    expect(steps).toBeGreaterThanOrEqual(13);
    // 編集を終えてから再生（編集を始めると止まる）
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    await page.click(".dashTime button[aria-label=先頭のコマへ]");
    const first = await page.evaluate(() => (window as unknown as Win).__analysis.dash.period.value as string);
    expect(first).toMatch(/^\d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}$/);
    await page.click(".dashTime button[aria-label=再生]");
    await page.waitForFunction((first) => (window as unknown as Win).__analysis.dash.period.value !== first, first, { timeout: 10_000 });
    await page.click(".dashTime button[aria-label=停止]");
    await settled(page);
    const v = await page.evaluate(() => (window as unknown as Win).__analysis.dash.period.value as string);
    const [lo, hi] = v.split("~");
    expect(lo.endsWith("-01")).toBe(true);
    const n = Number((await result("m1"))!.rows[0][0]);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(62);
    expect(await page.textContent(".dashTime .timeNow")).toMatch(/\d{4} 年 \d{1,2} 月/);
    expect(hi >= lo).toBe(true);
    await page.click(".dashTime button:has-text('すべて')");
    await settled(page);
    expect(Number((await result("m1"))!.rows[0][0])).toBe(800);
  });

  it("空間の集計（面の中・近く）と地名の色分け地図: SQL なしで", async () => {
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.startEdit());
    await page.click("#dashAddPanel");
    await page.click("[role=menuitem]:has-text('表')");
    await page.selectOption("select[aria-label=元のデータ]", "地域");
    await page.selectOption("select[aria-label=集計する記録のデータ]", "記録");
    expect(await page.textContent("[role=dialog]")).toContain("経度 LON・緯度 LAT");
    await page.selectOption("select[aria-label=項目の列]", "NAME");
    await page.fill("input[aria-label=題]", "地域ごとの記録");
    await page.click("#panelApply");
    await settled(page);
    const id = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string }[] }).panels.at(-1)!.id);
    const rows = (await result(id))!.rows.map((r) => [String(r[0]), Number(r[1])]);
    // 経度 139.705〜139.795（10 通り）: A に 5 通り・B に 5 通り。C は 0
    expect(rows).toEqual([["A", 400], ["B", 400], ["C", 0]]);
    // 近く（km 以内）: C は遠い
    await page.evaluate((id) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string; build: { spatial: object } }[] }).panels.find((x) => x.id === id)!;
      d.putPanel({ ...p, build: { ...p.build, spatial: { ...p.build.spatial, how: "near", km: 1 } } });
    }, id);
    await settled(page);
    const near = Object.fromEntries((await result(id))!.rows.map((r) => [String(r[0]), Number(r[1])]));
    expect(near.A).toBeGreaterThanOrEqual(400);
    expect(near.C).toBe(0);
    // 地図: 面を数で色分け（形の列も返す）
    await put({ id: "s2", kind: "map", title: "地域の地図", x: 0, y: 8, w: 6, h: 6, data: "地域",
      build: { group: "NAME", time: "", measure: "count", of: "", split: "", spatial: { records: "記録", at: { kind: "lonlat", lon: "LON", lat: "LAT" }, how: "inside", km: 1, shape: "SHAPE" } } });
    await settled(page);
    const m = await result("s2");
    expect(m?.columns).toEqual(["NAME", "SHAPE", "件数"]);
    expect(m?.state).toBe("done");
  });

  it("全体を書き出す: 画像（PNG）と PowerPoint（全体 1 枚とパネルごと 1 枚）", async () => {
    await page.click("#dashSave");
    await page.waitForFunction(() => !(window as unknown as Win).__analysis.dash.editing.value, null, { timeout: 30_000 });
    await settled(page);
    await page.click("#dashExport");
    const [png] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.click("[role=menuitem]:has-text('全体を画像')")]);
    const pngPath = join(tmp, "board.png");
    await png.saveAs(pngPath);
    const head = readFileSync(pngPath);
    expect(head.subarray(1, 4).toString()).toBe("PNG");
    expect(head.readUInt32BE(16)).toBeGreaterThan(1000);
    await page.click("#dashExport");
    const [pptx] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.click("[role=menuitem]:has-text('PowerPoint')")]);
    const pptPath = join(tmp, "board.pptx");
    await pptx.saveAs(pptPath);
    const zip = readFileSync(pptPath);
    expect(zip.subarray(0, 2).toString()).toBe("PK");
    const panels = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: unknown[] }).panels.length);
    const slides = (zip.toString("latin1").match(/ppt\/slides\/slide\d+\.xml/g) ?? []).filter((v, i, a) => a.indexOf(v) === i).length;
    expect(slides).toBe(panels + 1);
  });

  it("観測記録の報告書: 期間を選んで HTML で保存（MIKAGE の報告書と同じ形、地図は地図のパネルの今の見た目）", async () => {
    await page.click("#dashExport");
    await page.click("#dashReport");
    await page.waitForSelector(".reportCount", { timeout: 60_000 });
    // 地図ははじめの地図のパネル
    expect(await page.inputValue("#reportMap")).not.toBe("");
    await page.fill("#reportFrom", "2000-01-01");
    await page.fill("#reportTo", "2100-12-31");
    // 日付を途中まで消した間は作らない（ブラウザは空として渡すので、期限なしの報告書になる）
    await page.focus("#reportFrom");
    await page.keyboard.press("Backspace");
    await page.getByText("期間の開始が入力途中").waitFor();
    expect(await page.isDisabled("#reportSave")).toBe(true);
    await page.fill("#reportFrom", "2000-01-01");
    await page.waitForSelector(".reportCount");
    await page.check("#reportRecords");
    await page.fill("#reportTitle", "観測報告 テスト");
    const count = Number((await page.textContent(".reportCount"))!.match(/期間の記録 ([\d,]+) 件/)![1].replace(/,/g, ""));
    expect(count).toBeGreaterThan(0);
    const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.click("#reportSave")]);
    // ファイル名（観測報告_テスト_20261220.html）は単体テストで（ヘッドレスの Chromium は日本語の名前を「download」にする）
    const path = join(tmp, "report.html");
    await file.saveAs(path);
    const html = readFileSync(path, "utf8");
    expect(html).toContain("<h1>観測報告 テスト</h1>");
    expect(html).toContain("<dt>期間</dt><dd>2000-01-01 00:00 〜 2100-12-31 23:59</dd>");
    expect(html).toContain(`記録 ${count} 件`);
    expect(html).toContain("<h2>対象物ごとの流れ</h2>");
    expect(html).toContain("<h2>記録一覧</h2>");
    expect(html).toMatch(/<img src="data:image\/png;base64,[A-Za-z0-9+/=]{1000,}" alt="記録の位置" \/>/);
    await page.click("[role=dialog] button:has-text('閉じる')");
  });

  it("ArcGIS へは query とレイヤーの情報だけ。ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
