// クロス集計表と、グラフの「分けて並べる」: 編集の窓で作る・小計と合計・ますや名前を押して絞り込み・折りたたみ・見せ方・並べ替え・
// 軸と並び・前の期間との差・データを見る。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { clickMark, markPoint } from "./chart";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];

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

type Dash = Record<string, { value: unknown } & ((...a: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash } };
const settled = () => page.waitForFunction(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const all = [...Object.values(d.results.value as Record<string, { state: string }>), ...Object.values(d.dataResults.value as Record<string, { state: string }>)];
  return all.length > 0 && all.every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

// 記録 12 件: [ID, 分類, 地名, 日時, 全長]
const ROWS: [number, string | null, string, string, number][] = [
  [1, "船舶 > 貨物船", "千葉港", "2026-11-02", 100], [2, "船舶 > 貨物船", "千葉港", "2026-11-09", 200], [3, "船舶 > 貨物船", "千葉港", "2026-12-07", 300], [4, "船舶 > 貨物船", "東京港", "2026-12-14", 400],
  [5, "船舶 > 支援船", "千葉港", "2026-11-02", 40], [6, "船舶 > 支援船", "東京港", "2026-12-07", 60],
  [7, "航空機 > 旅客機", "羽田", "2026-11-09", 70], [8, "航空機 > 旅客機", "羽田", "2026-12-07", 70], [9, "航空機 > 旅客機", "羽田", "2026-12-14", 70], [10, "航空機 > 旅客機", "東京港", "2026-12-14", 70],
  [11, "車両", "東京港", "2026-12-07", 10], [12, null, "東京港", "2026-12-14", 0],
];
const DATA = [{ name: "記録", lang: "sql", key: "ID", time: "日時",
  text: `SELECT * FROM (${ROWS.map((r, i) => `SELECT ${r.map((v, k) => `${v === null ? "NULL" : typeof v === "number" ? v : `'${v}'`}${i ? "" : ` AS "${["ID", "分類", "地名", "日時", "全長"][k]}"`}`).join(", ")}`).join(" UNION ALL ")})` }];
const COUNT = { id: "件数", kind: "number", title: "件数", x: 0, y: 0, w: 3, h: 2, lang: "sql", text: 'SELECT COUNT(*) AS "件数" FROM "記録"', chart: null, map: [], number: { value: "件数", reference: "", unit: "件" }, body: "", script: "", pick: null, data: "記録", link: "filter",
  build: { group: "", time: "", measure: "count", of: "", split: "" } };

const fresh = async (kind: string) => {
  await page.evaluate(([p, d, k]) => {
    const dash = (window as unknown as Win).__analysis.dash;
    dash.create([p], d, [], {});
    dash.editorPanel.value = dash.blankPanel(k);
  }, [COUNT, DATA, kind] as const);
  await settled();
  await page.waitForSelector("[role=dialog]");
};
const apply = async () => { await page.click("#panelApply"); await settled(); };
const number = () => page.locator("section[data-panel='件数'] .number").innerText();
const labels = () => page.evaluate(() => ((window as unknown as Win).__analysis.dash.selections.value as { label: string }[]).map((x) => x.label));
const lines = () => page.locator(".crossPanel tbody tr[data-line], .crossPanel tfoot tr").evaluateAll((trs) => trs.map((tr) => [...tr.children].map((x) => (x.textContent ?? "").trim())));
const heads = () => page.locator(".crossPanel thead th").allInnerTexts();
const cell = (row: string, col: number) => page.locator(`.crossPanel tr:has(th:text-is("${row}")) td`).nth(col);

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashTemplates");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("クロス集計表", () => {
  it("編集の窓で行と列を選ぶと、分類は 2 段の行・小計・合計つきの表に", async () => {
    await fresh("cross");
    await page.getByLabel("行に追加する列").selectOption("分類");
    await page.getByLabel("列に追加する列").selectOption("地名");
    await apply();
    expect(await heads()).toEqual(["分類", "東京港", "千葉港", "羽田", "合計"]);
    expect(await lines()).toEqual([
      ["船舶", "2", "4", "", "6"], ["貨物船", "1", "3", "", "4"], ["支援船", "1", "1", "", "2"],
      ["航空機", "1", "", "3", "4"], ["旅客機", "1", "", "3", "4"],
      ["車両", "1", "", "", "1"], ["（空）", "1", "", "", "1"], ["合計", "5", "4", "3", "12"],
    ]);
  });

  it("ますを押すと行と列の値で絞り、もう一度で外す。Ctrl で足す。見出しはその行すべて", async () => {
    await cell("貨物船", 1).click();
    await settled();
    expect(await number()).toBe("3 件");
    expect(await labels()).toEqual(["貨物船・千葉港"]);
    expect(await cell("貨物船", 1).getAttribute("aria-selected")).toBe("true");
    await cell("旅客機", 2).click({ modifiers: ["Control"] });
    await settled();
    expect(await number()).toBe("6 件");
    await cell("旅客機", 2).click();
    await settled();
    await cell("旅客機", 2).click();
    await settled();
    expect([await number(), await labels()]).toEqual(["12 件", []]);
    await page.locator('.crossPanel th:has-text("船舶")').first().click();
    await settled();
    expect(await number()).toBe("6 件");
    // 右下の合計は、選択を外す
    await cell("合計", 3).click();
    await settled();
    expect(await number()).toBe("12 件");
  });

  it("折りたたみ・列の見出しで並べ替え・見せ方の切り替え・データを見る", async () => {
    await page.click('.crossPanel [aria-label="「船舶」を折りたたむ"]');
    expect((await lines()).map((l) => l[0])).toEqual(["船舶", "航空機", "旅客機", "車両", "（空）", "合計"]);
    await page.click('.crossPanel thead button:has-text("羽田")');
    expect((await lines()).map((l) => l[0])[0]).toBe("航空機");
    await page.click(".crossSwitch button:has-text('行の %')");
    await expect.poll(async () => (await lines())[0]).toEqual(["航空機", "25.0%", "", "75.0%", "100.0%"]);
    const panel = page.locator("section[data-panel]:has(.crossPanel)");
    await panel.locator("header button").last().click();
    await page.click("[role=menuitem]:has-text('データを表示')");
    const dialog = page.locator("[role=dialog]");
    await dialog.waitFor();
    expect(await dialog.innerText()).toContain("東京港（行の %）");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  });

  it("前の期間との差: 期間がなければ値のまま理由を、あれば増減", async () => {
    await page.click(".crossSwitch button:has-text('前の期間との差')");
    await settled();
    expect(await page.locator(".crossNote").innerText()).toContain("比較には期間の選択が必要");
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setLayoutProps({ period: "all" });
      d.setPeriod("2026-12-01~2026-12-31");
    });
    await settled();
    expect(await page.locator(".crossNote").innerText()).toContain("前の期間（2026-11-01〜2026-11-30）との差");
    // 旅客機: 11 月 1 件（羽田）→ 12 月 3 件（羽田 2・東京港 1）
    await expect.poll(async () => (await lines()).find((l) => l[0] === "旅客機")?.at(-1)).toBe("+2");
    // 千葉港の支援船は 12 月にない
    await page.click('.crossPanel [aria-label="「船舶」を開く"]');
    expect((await lines()).find((l) => l[0] === "支援船")?.includes("−1")).toBe(true);
  });
});

describe("分けて並べる", () => {
  const facets = () => page.locator(".facet").evaluateAll((els) => els.map((e) => [e.querySelector(".facetName")!.textContent, e.querySelector(".facetCount")?.textContent ?? ""]));

  it("編集の窓で分ける列を選ぶと、値ごとのグラフが多い順（同じ数は名前の順）に並ぶ", async () => {
    await fresh("chart");
    await page.getByLabel("項目の列").selectOption("地名");
    await page.getByLabel("分割する列").selectOption("分類");
    expect(await page.getByLabel("題", { exact: true }).getAttribute("placeholder")).toBe("地名ごとの件数（分類別）");
    await apply();
    await page.waitForSelector(".facet .echart");
    expect(await facets()).toEqual([["旅客機", "4 件"], ["貨物船", "4 件"], ["支援船", "2 件"], ["車両", "1 件"], ["（空）", "1 件"]]);
  });

  it("名前を押すとその値で、棒を押すとその値と項目で絞る", async () => {
    await page.click(".facetName:has-text('旅客機')");
    await settled();
    expect([await number(), await labels()]).toEqual(["4 件", ["分類 = 航空機 > 旅客機"]]);
    expect(await page.locator(".facetName:has-text('旅客機')").getAttribute("aria-pressed")).toBe("true");
    await page.click(".facetName:has-text('支援船')", { modifiers: ["Control"] });
    await settled();
    expect(await number()).toBe("6 件");
    // 項目はどのグラフも同じ並び（東京港・千葉港・羽田）。貨物船の千葉港は 3 件
    await clickMark(page, ".facet[data-facet='貨物船']", "v0", 1);
    await settled();
    expect(await number()).toBe("3 件");
    expect(await labels()).toEqual(["地名 = 千葉港・分類 = 船舶 > 貨物船"]);
    await clickMark(page, ".facet[data-facet='貨物船']", "v0", 1);
    await settled();
    expect(await number()).toBe("12 件");
    // 値が NULL のグラフの名前
    await page.click(".facetName:has-text('（空）')");
    await settled();
    expect(await number()).toBe("1 件");
    await page.click(".facetName:has-text('（空）')");
    await settled();
  });

  it("縦軸をそろえると、同じ件数の棒は同じ長さ。1 つずつにすると変わる", async () => {
    // 横棒の真ん中: 0 からの長さの半分。支援船・車両の東京港は、どちらも 1 件
    const width = async (name: string) => {
      const at = await markPoint(page, `.facet[data-facet='${name}']`, "v0", 0);
      const box = (await page.locator(`.facet[data-facet='${name}'] .echart`).boundingBox())!;
      return Math.round(at.x - box.x);
    };
    expect(await width("車両")).toBe(await width("支援船"));
    const [cargo, car] = [await width("貨物船"), await width("車両")];
    expect(cargo).toBe(car);
    const id = await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string; kind: string }[] }).panels.find((p) => p.kind === "chart")!.id);
    await page.evaluate((k) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string; facet: object }[] }).panels.find((x) => x.id === k)!;
      d.putPanel({ ...p, facet: { ...p.facet, axis: "own", max: 4 } });
    }, id);
    await settled();
    await expect.poll(async () => (await width("車両")) > (await width("貨物船"))).toBe(true);
    expect(await page.locator(".facetNote").innerText()).toContain("ほか 1（4 まで表示）");
  });

  it("ほかのパネルの選択で絞ると、並びはそのままで、絞った件数と全体の件数", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = d.blankPanel("table") as unknown as object;
      d.putPanel({ ...p, id: "地名", title: "地名", build: { group: "地名", time: "", measure: "count", of: "", split: "" } });
    });
    await settled();
    await page.locator("section[data-panel='地名'] td:has-text('東京港')").first().click();
    await settled();
    expect(await facets()).toEqual([["旅客機", "1 / 4 件"], ["貨物船", "1 / 4 件"], ["支援船", "1 / 2 件"], ["車両", "1 件"]]);
  });

  it("画面の誤りなし", () => {
    expect(errors).toEqual([]);
  });
});
