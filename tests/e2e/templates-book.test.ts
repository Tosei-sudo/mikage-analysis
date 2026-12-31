// テンプレートを選ぶ窓（見出し・検索・見取り図）と、場面ごとのテンプレート（2026-12-22）: 模擬サーバーの表でどのパネルも問えて、押すとほかのパネルが絞られる。
// MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から開く。書き込まない。
// 「撮像計画」は模擬サーバーに今日・明日の撮像を足して試し、終わりに消す（ほかのテストの数を変えない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown } & ((...a: unknown[]) => unknown)> } };
type R = Record<string, { state: string; error?: string; answer?: { columns: string[]; rows: unknown[][] } }>;
const results = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.results.value as R);
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

async function openDialog(): Promise<void> {
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
  await page.click("#dashTemplates");
  await page.waitForSelector("#templateSearch");
}
/** テンプレートから作って、データとパネルを問い終えるまで待つ。 */
async function make(id: string): Promise<R> {
  await openDialog();
  await page.click(`.dashTemplate[data-template=${id}]`);
  await page.waitForSelector("section[data-panel=t2]", { timeout: 60_000 });
  await page.waitForFunction(() => Object.values((window as unknown as Win).__analysis.dash.dataResults.value as Record<string, { state: string }>).every((x) => x.state !== "running") && !document.querySelector(".partWait"), null, { timeout: 60_000 });
  await settled();
  return results();
}
const troubles = async () => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const list = (r: R) => Object.entries(r).filter(([, x]) => x.error).map(([k, x]) => `${k}: ${x.error}`);
  return [...list(d.dataResults.value as R), ...list(d.results.value as R)];
});

const ready = async () => {
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
};

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await ready();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("テンプレートを選ぶ窓", () => {
  it("場面ごとの見出し・見取り図・検索（中の部品の名前でも）。合うものがなければその旨", async () => {
    await openDialog();
    expect(await page.locator("#templateList h3").allInnerTexts()).toEqual([
      expect.stringContaining("現場の作業"), expect.stringContaining("撮像計画"), expect.stringContaining("観測と分析"), expect.stringContaining("品質と報告"),
    ]);
    const all = await page.locator(".dashTemplate").count();
    expect(await page.locator(".dashTemplate svg.templatePlan rect").count()).toBeGreaterThan(all * 3);
    expect(await page.getAttribute(".dashTemplate[data-template=workbench] svg", "aria-label")).toBe("配置: 画像のカード・画像を見る・観測記録の作成・画像の観測記録・画像の評価");
    await page.fill("#templateSearch", "引き継ぎメモ");
    expect(await page.locator(".dashTemplate").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.template))).toEqual(["shift"]);
    await page.fill("#templateSearch", "ないもの");
    expect(await page.innerText("#templateList")).toContain("「ないもの」に該当するテンプレートなし");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#templateSearch", { state: "detached" });
  });
});

describe("現場の作業", () => {
  it("判読の作業台: カードを押すと、その画像の観測記録だけに。評価の対象もその画像", async () => {
    await make("workbench");
    expect(await troubles()).toEqual([]);
    // 模擬サーバーの記録は 7 日前の画像のもの
    await page.click("text=/^30 日$/");
    await settled();
    const r = await results();
    const all = r.t4.answer!.rows.length;
    expect(all).toBeGreaterThan(0);
    await page.waitForSelector("section[data-panel=t2] .imageCard", { timeout: 60_000 });
    const cards = page.locator("section[data-panel=t2] .imageCard");
    const n = await cards.count();
    expect(n).toBe(r.t2.answer!.rows.length);
    const id = r.t2.answer!.columns.indexOf("IMG_ID");
    const counts: number[] = [];
    for (let i = 0; i < n; i++) {
      await cards.nth(i).locator("text=/^20\\d\\d-/").first().click();
      // 評価の対象の欄が、押した画像に
      await page.waitForFunction((x) => document.querySelector("section[data-panel=t5]")?.textContent?.includes(x), String(r.t2.answer!.rows[i][id]), { timeout: 30_000 });
      await settled();
      counts.push((await results()).t4.answer!.rows.length);
    }
    expect(counts.reduce((a, b) => a + b, 0)).toBe(all);
    expect(counts).toContain(0);
  });

  it.each(["recordCheck", "shift", "requestDesk", "eventDesk"])("%s: どのデータ・パネルも問える", async (id) => {
    await make(id);
    expect(await troubles()).toEqual([]);
  });

  it("イベント対応: イベントを選ぶと、範囲と期間の中の観測記録だけに", async () => {
    const r = await make("eventDesk");
    const all = r.t6.answer!.rows.length;
    const cards = r.t2.answer!.rows.length;
    expect(cards).toBeGreaterThan(0);
    const counts = await page.evaluate(async (n) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "t2")!;
      const out: number[] = [];
      for (let i = 0; i < n; i++) {
        d.selectRows(p, [i], false);
        await new Promise((ok) => setTimeout(ok, 200));
        out.push((d.results.value as R).t6.answer!.rows.length);
      }
      return out;
    }, cards);
    // イベントと記録の組ごとに 1 行なので、イベントごとの数を足すと全部
    expect(counts.reduce((a, b) => a + b, 0)).toBe(all);
  });
});

describe("撮像計画", () => {
  const REST = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services/Requests/FeatureServer`;
  const SHOTS = `${REST}/3`;
  const HISTORY = `${REST}/1`;
  /** 今日（日本時間）から n 日後の「YYYY-MM-DD」。 */
  const day = (n: number) => new Date(Date.now() + 9 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
  const jst = (d: string, time: string) => Date.parse(`${d}T${time}:00+09:00`);
  const ring = [[139.85, 35.35], [139.9, 35.35], [139.9, 35.4], [139.85, 35.4], [139.85, 35.35]];
  const shot = (id: string, d: string, time: string, satellite: string, sensor: string, mode: string, scenes: number) => ({
    attributes: { SHOT_ID: id, TARGET_DAY: d, TARGET_DATE: jst(d, "00:00"), PASS_TIME: jst(d, time), SYSTEM: sensor, SATELLITE: satellite, SENSOR: sensor, SENSOR_MODE: mode, SCENES: scenes, SHOT_COUNT: 1, REQUEST_GROUP: "第1班", REQ_NAMES: id },
    geometry: { rings: [ring] },
  });
  async function edit(layer: string, edits: Record<string, string>): Promise<void> {
    const r = await fetch(`${layer}/applyEdits`, { method: "POST", body: new URLSearchParams({ f: "json", ...edits }) });
    expect(r.ok).toBe(true);
  }
  async function clear(): Promise<void> {
    for (const layer of [SHOTS, HISTORY]) {
      const q = new URLSearchParams({ where: "SHOT_ID LIKE 'E2E-PLAN-%'", outFields: "OBJECTID", returnGeometry: "false", f: "json" });
      const { features } = (await (await fetch(`${layer}/query?${q}`)).json()) as { features: { attributes: { OBJECTID: number } }[] };
      if (features.length) await edit(layer, { deletes: features.map((f) => f.attributes.OBJECTID).join(",") });
    }
  }
  beforeAll(async () => {
    await clear();
    await edit(SHOTS, { adds: JSON.stringify([
      shot("E2E-PLAN-1", day(0), "10:30", "SAR-Y 1", "SAR-Y", "スポットライト", 3), shot("E2E-PLAN-2", day(0), "05:10", "OPT-X1", "OPT-X1", "", 2),
      shot("E2E-PLAN-3", day(1), "09:20", "SAR-Y 1", "SAR-Y", "スポットライト", 4), shot("E2E-PLAN-4", day(2), "09:00", "SAR-Y 1", "SAR-Y", "スポットライト", 1),
    ]) });
    await edit(HISTORY, { adds: JSON.stringify([["1", day(0), "撮像済み"], ["3", day(1), null]].map(([n, d, captured]) => ({ attributes: { SHOT_ID: `E2E-PLAN-${n}`, REQ_ID: `E2E-PLAN-${n}`, TARGET_DAY: d, RESULT: "採用", CAPTURED: captured } }))) });
    // 前のテンプレートで読んだ表を使い回さないよう、開き直す
    await page.reload();
    await ready();
  });
  afterAll(clear);

  /** パネルの答えを、列の名前で引ける行に。 */
  const rows = (r: R, id: string) => r[id].answer!.rows.map((x) => Object.fromEntries(r[id].answer!.columns.map((c, i) => [c, x[i]])));
  const mine = (r: R) => rows(r, "t7").filter((x) => String(x.SHOT_ID).startsWith("E2E-PLAN-")).map((x) => [x.日, x.SHOT_ID, x.結果]);
  const choose = async (panel: string, value: string) => {
    await page.evaluate(([id, v]) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setSelector((d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === id)!, { list: [v] });
    }, [panel, value]);
    await settled();
    return results();
  };

  it("今日・明日の撮像予定: 今日と明日の分だけを通過時刻の順に、出力履歴の結果つきで。日を選ぶとその日だけに", async () => {
    const r = await make("shotPlan");
    expect(await troubles()).toEqual([]);
    expect(mine(r)).toEqual([["今日", "E2E-PLAN-2", "履歴なし"], ["今日", "E2E-PLAN-1", "撮像済み"], ["明日", "E2E-PLAN-3", "見込み"]]);
    expect(rows(r, "t7").find((x) => x.SHOT_ID === "E2E-PLAN-1")!.通過時刻).toBe(`${day(0)} 10:30`);
    const now = await choose("t1", "明日");
    expect(mine(now)).toEqual([["明日", "E2E-PLAN-3", "見込み"]]);
    expect(rows(now, "t5").every((x) => x.今日 === 0)).toBe(true);
  });

  it("次に撮れる機会: 地域を選ぶと、次に撮れる日がその地域だけになり、撮像の機会を計算する", async () => {
    const r = await make("nextChance");
    expect(await troubles()).toEqual([]);
    const all = rows(r, "t4");
    expect(all.length).toBeGreaterThan(1);
    await page.click(`section[data-panel=t3] [role=checkbox][aria-label="${all[0].NAME}"]`);
    await settled();
    expect(rows(await results(), "t4").map((x) => x.NAME)).toEqual([all[0].NAME]);
    await page.waitForFunction(() => /\d+ 回/.test(document.querySelector("section[data-panel=t5]")?.textContent ?? ""), null, { timeout: 60_000 });
  });

  it("撮像依頼の状況: 依頼 → 出力 → 採用 → 撮像 と減り、期限が近い依頼は期限の早い順。チームを選ぶとそのチームだけに", async () => {
    const r = await make("requestFlow");
    expect(await troubles()).toEqual([]);
    const sum = (column: string) => rows(r, "t5").reduce((n, x) => n + Number(x[column]), 0);
    const steps = ["撮像依頼", "出力", "採用", "撮像"].map(sum);
    expect(steps[0]).toBeGreaterThan(0);
    expect(steps).toEqual([...steps].sort((a, b) => b - a));
    const ends = rows(r, "t2").map((x) => String(x.期限));
    expect(ends).toEqual([...ends].sort());
    const team = String(rows(r, "t6")[0].REQUEST_GROUP);
    await page.click("button.treePick[aria-label=チーム]");
    await page.click(`[role=tree] [role=checkbox][aria-label="${team}"]`);
    await settled();
    expect(new Set(rows(await results(), "t6").map((x) => x.REQUEST_GROUP))).toEqual(new Set([team]));
    await page.keyboard.press("Escape");
  });

  it("年間撮像上限: 上限ごとの残りが、MIKAGE の年間撮像上限の部品と同じ", async () => {
    const r = await make("quotaYear");
    expect(await troubles()).toEqual([]);
    const limits = rows(r, "t5").filter((x) => x.残り !== null);
    expect(limits.length).toBeGreaterThan(0);
    expect(rows(r, "t5").reduce((n, x) => n + Number(x.消費) + Number(x.見込み), 0)).toBeGreaterThan(0);
    for (const x of limits) {
      await page.locator(`section[data-panel=t2] .quotaCard[data-quota-label="${x.上限}"] .quotaRest:has-text("残り ${x.残り} 枚")`).waitFor({ timeout: 60_000 });
    }
    const label = String(limits[0].上限);
    expect(rows(await choose("t1", label), "t5").map((x) => x.上限)).toEqual([label]);
  });
});

describe("観測と分析", () => {
  // サンプルの記録は 2 件（個体・地名なし）なので、個体「□□」（組織 ORG-SAMPLE03 と 04 に紐付け）の横須賀港の記録と通報を足す
  const REST = () => `http://127.0.0.1:${process.env.MOCK_PORT || 8790}/arcgis/rest/services`;
  const RECORD = "OBS-E2E-SHEET";
  const edit = async (layer: string, op: "addFeatures" | "deleteFeatures", form: Record<string, string>) => {
    const r = await fetch(`${REST()}/${layer}/${op}`, { method: "POST", body: new URLSearchParams({ ...form, f: "json" }) });
    if (!r.ok) throw new Error(`${layer}/${op}: ${r.status}`);
  };
  const clean = async () => {
    for (const layer of ["Observations/FeatureServer/0", "Alerts/FeatureServer/2"]) await edit(layer, "deleteFeatures", { where: `OBS_ID = '${RECORD}'` });
  };
  /** 前のテストで読んだ表は残っているので、ページを開き直す。 */
  const again = async () => {
    await page.reload();
    await ready();
  };
  beforeAll(async () => {
    await clean();
    const at = Date.now() - 2 * 86_400_000;
    await edit("Observations/FeatureServer/0", "addFeatures", {
      features: JSON.stringify([{
        attributes: {
          OBS_ID: RECORD, IMAGE_TIME: at, OBJECT_ID: "E2E-THING", OBJECT_NAME: "□□", MEMBER_ID: "00000000-0000-0000-0000-000000002329", KIND: "船舶 > 支援船 > 〇〇級",
          PRESENT: 1, ACTIVITY: "停泊", NAMED_AREA_OBJECTID: 2, SATELLITE: "OPT-X1", OBSERVER: "e2e",
        },
        geometry: { x: 139.71, y: 35.27 },
      }]),
    });
    await edit("Alerts/FeatureServer/2", "addFeatures", {
      features: JSON.stringify([{ attributes: { OBS_ID: RECORD, REPORT_NAME: "速報", TEXT: "□□ を確認", REPORTED_AT: at + 3_600_000, REPORTED_BY: "e2e", MANUAL: 0, ITEM_TYPE: "observation" } }]),
    });
    await again();
  });
  afterAll(async () => {
    await clean();
    await again();
  });

  /** 木（t1）の 1 つを選んで、問い終えた答え。 */
  const pick = async (label: string): Promise<R> => {
    await page.locator("section[data-panel=t1] .treeRow", { hasText: label }).getByText(label).first().click({ timeout: 15_000 });
    await page.waitForFunction((x) => document.body.innerText.includes(`= ${x}`), label);
    await settled();
    return results();
  };
  const column = (r: R, id: string, name: string) => r[id].answer!.rows.map((x) => x[r[id].answer!.columns.indexOf(name)]);

  it.each(["unusualMoves", "whenWhere"])("%s: どのデータ・パネルも問える", async (id) => {
    await make(id);
    expect(await troubles()).toEqual([]);
  });

  it("個体カルテ: 分類のツリーで個体を選ぶと、どのパネルもその個体の記録だけに。動きの線も", async () => {
    const all = await make("memberSheet");
    expect(await troubles()).toEqual([]);
    expect(all.t4.answer!.rows.length).toBeGreaterThan(1);
    const r = await pick("□□");
    for (const id of ["t2", "t3", "t4"]) expect(column(r, id, "OBS_ID"), id).toEqual([RECORD]);
    expect(r["t3~track"].answer!.rows.length).toBe(1);
  });

  it("地名カルテ: 地名を選ぶと、カード・記録・最後の画像・通報がその地名だけに", async () => {
    const all = await make("areaSheet");
    expect(await troubles()).toEqual([]);
    expect(all.t2.answer!.rows.length).toBeGreaterThan(1);
    expect(column(all, "t6", "通報文")).toContain("□□ を確認");
    const r = await pick("長浦港");
    expect(column(r, "t2", "名前")).toEqual(["長浦港"]);
    expect(column(r, "t4", "地名")).toEqual(["長浦港"]);
    expect([r.t5.answer!.rows.length, r.t6.answer!.rows.length]).toEqual([0, 0]);
  });

  it("組織ごとの動き: 組織を選ぶと、その組織の記録だけに（上の組織には下の組織の分も）", async () => {
    const all = await make("orgMoves");
    expect(await troubles()).toEqual([]);
    expect(column(all, "t5", "OBS_ID")).toEqual([RECORD]);
    expect(new Set(column(all, "t3", "組織"))).toEqual(new Set(["サンプル海軍", "第2支援群", "サンプル造船"]));
    const r = await pick("第1支援群");
    expect(column(r, "t2", "名前")).toEqual(["第1支援群"]);
    expect(r.t5.answer!.rows).toEqual([]);
  });

  it.each([["areaSheet", "t2", "t7"], ["buildingState", "t3", "t6"], ["eventDesk", "t3", "t9"]])("%s: 「3D マップ」のタブを開くと、地面・記録・建物の場面", async (id, host, tab) => {
    await make(id);
    await page.locator(`section[data-panel=${host}] [role=tab]`, { hasText: "3D マップ" }).click();
    await page.waitForFunction((x) => {
      const m = (window as unknown as { __analysis: { open3d: Map<string, { state: () => { busy: boolean; frames: number } }> } }).__analysis.open3d.get(x);
      return m && m.state().frames > 1 && !m.state().busy;
    }, tab, { timeout: 60_000 });
    expect(await troubles()).toEqual([]);
    expect(await page.locator(`section[data-panel=${host}] .noWebgl`).count()).toBe(0);
  });

  it("建物の状態: 変更記録を押すと、その建物だけに（立体の対象も）", async () => {
    const all = await make("buildingState");
    expect(await troubles()).toEqual([]);
    expect(all.t3.answer!.rows.length).toBeGreaterThan(1);
    await page.locator("section[data-panel=t4]").getByText("隣の建物（サンプル）").first().click();
    await page.waitForFunction(() => document.querySelector("section[data-panel=t5]")?.textContent?.includes("BLD-0002"), null, { timeout: 30_000 });
    await settled();
    expect(column(await results(), "t3", "BUILDING_ID")).toEqual(["BLD-0002"]);
  });
});

describe("品質と報告", () => {
  it.each(["imageReviews", "weekly"])("%s: どのデータ・パネルも問える", async (id) => {
    await make(id);
    expect(await troubles()).toEqual([]);
  });

  it("分類体系と活動の棚卸し: 分類を押すと、記録がその分類とその下だけに", async () => {
    const r = await make("taxonomyReview");
    expect(await troubles()).toEqual([]);
    const [name, n] = ["分類", "件数"].map((c) => r.t2.answer!.columns.indexOf(c));
    const all = r.t8.answer!.rows.length;
    // 記録のある分類のうち、いちばん少ないもの
    const row = r.t2.answer!.rows.filter((x) => Number(x[n]) > 0).sort((a, b) => Number(a[n]) - Number(b[n]))[0];
    expect(Number(row[n])).toBeLessThan(all);
    await page.locator("section[data-panel=t2]").getByText(String(row[name]), { exact: true }).first().click();
    await page.waitForFunction((want) => {
      const x = ((window as unknown as Win).__analysis.dash.results.value as R).t8;
      return x.state !== "running" && x.answer!.rows.length === want;
    }, Number(row[n]), { timeout: 30_000 });
  });

  it("AI 検出の精度: 照合・画像ごと・推移の 3 つの見方。クラスを選ぶと検出が減り、正解は検出のある画像の記録だけ", async () => {
    const r = await make("aiAccuracy");
    expect(await troubles()).toEqual([]);
    const all = r.t6.answer!.rows.length;
    expect(all).toBeGreaterThan(0);
    const shown = () => page.evaluate(() => ["t3", "t4", "t5"].map((id) => document.querySelector(`section[data-panel=${id}] [aria-pressed=true], section[data-panel=${id}] [data-state=on], section[data-panel=${id}] [aria-selected=true]`)?.textContent));
    await expect.poll(shown, { timeout: 30_000 }).toEqual(["照合", "画像ごと", "モデルの推移"]);
    const images = r.t6.answer!.columns.indexOf("IMAGE_ID");
    const truth = r["t6~obs"].answer!;
    const ids = new Set(r.t6.answer!.rows.map((x) => x[images]));
    expect(truth.rows.every((x) => ids.has(x[truth.columns.indexOf("IMAGE_ID")]))).toBe(true);
    const cls = r.t2.answer!;
    await page.evaluate((v) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setSelector((d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "t2")!, { list: [v] });
    }, String(cls.rows[0][0]));
    await page.waitForFunction((n) => {
      const x = ((window as unknown as Win).__analysis.dash.results.value as R).t6;
      return x.state !== "running" && x.answer!.rows.length > 0 && x.answer!.rows.length < n;
    }, all, { timeout: 30_000 });
  });

  it("AI 検出の精度: 開いたまま置いても地図を描き直し続けない・同じデータの行をパネルの数だけ持たない（メモリ不足になる）", async () => {
    await make("aiAccuracy");
    await page.waitForTimeout(1500);
    const idle = await page.evaluate(async () => {
      // 毎コマ動くネットワーク図のもの（いちばん多く頼む 1 つ）のほかに、次のコマを頼んだ数 = 地図を描いた数
      const was = window.requestAnimationFrame;
      const asked = new Map<FrameRequestCallback, number>();
      window.requestAnimationFrame = (f) => { asked.set(f, (asked.get(f) ?? 0) + 1); return was.call(window, f); };
      await new Promise((ok) => setTimeout(ok, 2000));
      window.requestAnimationFrame = was;
      const counts = [...asked.values()].sort((a, b) => b - a);
      const n = counts.slice(1).reduce((a, b) => a + b, 0);
      const r = (window as unknown as Win).__analysis.dash.results.value as R;
      return { n, same: ["t4", "t5"].every((id) => r[id].answer!.rows === r.t3.answer!.rows) };
    });
    // 重ねた「観測記録」（描き方を決めていない層）を毎回新しい層と見ると、描く → 出し直す → 描く、が止まらない
    expect(idle.n).toBeLessThan(10);
    expect(idle.same).toBe(true);
  });
});

describe("全体", () => {
  it("書き込みの要求なし・ページのエラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
