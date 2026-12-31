// ダッシュボードの保存を待つ間（2026-12-22 tsudo「保存完了まで時間かかると何度か押して重複して新規作成しちゃうときがある」）:
// 待つ間は「保存中…」を出して押せなくし、続けて押しても 1 つだけ作る。答えが届かなかったときに保存し直しても 1 つ。
// 作ったダッシュボードは最後に消す（模擬サーバーのデータはほかの e2e と共有）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { fetchAsPage, notARead } from "./reads";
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

type Item = { id: string; title: string; revision?: number };
type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
const text = (body: string) => ({ body, title: "メモ", w: 4, h: 3 });

/** 文字のパネルだけの新しいダッシュボード（題を付けて編集中）。 */
async function draft(title: string): Promise<void> {
  await page.evaluate(([title, panel]) => {
    const d = (window as unknown as Win).__analysis.dash;
    d.create([{ ...(d.blankPanel("text") as object), ...(panel as object) }], [], [], { title });
  }, [title, text("一つ目")] as const);
  await page.waitForSelector("#dashSave");
}

/** サーバーにある、この題のダッシュボード。 */
const saved = (title: string) => page.evaluate(async (title) => {
  const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string }[] };
  return v.items.filter((x) => x.title === title);
}, title) as Promise<Item[]>;

const state = () => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  return { item: d.item.value as Item | null, editing: d.editing.value as boolean, panels: (d.layout.value as { panels: unknown[] }).panels.length };
});
const done = () => page.waitForFunction(() => (window as unknown as Win).__analysis.dash.writing.value === "", null, { timeout: 30_000 });

/** 次の頼み（mikage/<path>）を止めておく。go() で通す。asks は届いた数。 */
async function hold(path: string): Promise<{ asks: () => number; go: () => Promise<void> }> {
  let n = 0;
  let open = () => {};
  const gate = new Promise<void>((ok) => { open = ok; });
  const on = async (route: Route) => {
    n += 1;
    await gate;
    await route.continue();
  };
  await page.route(`**/mikage/${path}`, on);
  return { asks: () => n, go: async () => { open(); await done(); await page.unroute(`**/mikage/${path}`, on); } };
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashNew", { timeout: 30_000 });
});
beforeEach(async () => {
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.close(true));
});
afterAll(async () => {
  await page?.evaluate(async () => {
    const send = (path: string, body: unknown) => fetch(`mikage/dashboards/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string; revision: number }[] };
    for (const x of v.items) if (x.title.startsWith("保存の試し")) await send("delete", { id: x.id, revision: x.revision });
  }).catch(() => {});
  await browser?.close();
  server?.kill();
});

describe("ダッシュボードの保存を待つ間", () => {
  it("続けて押しても 1 つだけ作る。待つ間は「保存中…」で、編集もできない", async () => {
    await draft("保存の試し 1");
    const h = await hold("dashboards/save");
    await page.dblclick("#dashSave");
    await page.waitForSelector("#dashSave:has-text('保存中…')");
    expect(await page.isDisabled("#dashSave")).toBe(true);
    expect(await page.getAttribute(".dashBoard", "inert")).not.toBeNull();
    // ボタンのほか（ページの中の頼み・Ctrl+Z）でも重ねない
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.dash.saveNow())).toBe(false);
    await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.undo(); });
    expect((await state()).panels).toBe(1);
    await h.go();
    expect(h.asks()).toBe(1);
    expect((await state()).editing).toBe(false);
    expect(await page.getAttribute(".dashBoard", "inert")).toBeNull();
    expect(await saved("保存の試し 1")).toHaveLength(1);
  });

  it("「複製」を続けて押しても 1 つだけ", async () => {
    await draft("保存の試し 2");
    await page.click("#dashSave");
    await page.waitForSelector("#dashCopy", { timeout: 30_000 });
    const h = await hold("dashboards/save");
    await page.dblclick("#dashCopy");
    await page.waitForSelector("#dashCopy:has-text('複製中…')");
    expect(await page.isDisabled("#dashEdit")).toBe(true);
    await h.go();
    expect(h.asks()).toBe(1);
    expect((await state()).item?.title).toBe("保存の試し 2（コピー）");
    expect(await saved("保存の試し 2（コピー）")).toHaveLength(1);
    // もう一度の複製は別のもの
    await page.click("#dashCopy");
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.dash.item.value as Item | null)?.title.endsWith("（コピー）（コピー）"), null, { timeout: 30_000 });
    expect(await saved("保存の試し 2（コピー）")).toHaveLength(1);
  });

  it("書いたあとの答えが届かずに失敗と出ても、保存し直すと同じ 1 つ", async () => {
    await draft("保存の試し 3");
    const lost = async (route: Route) => {
      await fetchAsPage(route);
      await route.abort();
    };
    await page.route("**/mikage/dashboards/save", lost);
    await page.click("#dashSave");
    await page.waitForSelector("#status .msg.bad:has-text('保存に失敗')", { timeout: 30_000 });
    await page.unroute("**/mikage/dashboards/save", lost);
    expect(await saved("保存の試し 3")).toHaveLength(1);
    expect(await state()).toMatchObject({ editing: true, item: { id: "" } });
    await page.click("#dashSave");
    await page.waitForSelector("#dashEdit", { timeout: 30_000 });
    const all = await saved("保存の試し 3");
    expect(all).toHaveLength(1);
    expect((await state()).item?.id).toBe(all[0].id);
    // 次に作るものは別
    await draft("保存の試し 3b");
    await page.click("#dashSave");
    await page.waitForSelector("#dashEdit", { timeout: 30_000 });
    expect((await state()).item?.id).not.toBe(all[0].id);
  });

  it("待つ間に別の画面から足したパネルは消えずに、編集中のまま残る", async () => {
    await draft("保存の試し 4");
    const h = await hold("dashboards/save");
    await page.click("#dashSave");
    await page.waitForSelector("#dashSave:has-text('保存中…')");
    await page.evaluate((panel) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.putPanel({ ...(d.blankPanel("text") as object), ...panel });
    }, text("二つ目"));
    await h.go();
    const s = await state();
    expect(s).toMatchObject({ editing: true, panels: 2 });
    expect(s.item?.id).toMatch(/^DB-[0-9A-Z]{8}$/);
    await page.click("#dashSave");
    await page.waitForSelector("#dashEdit", { timeout: 30_000 });
    expect((await state()).item?.id).toBe(s.item!.id);
    expect(await saved("保存の試し 4")).toHaveLength(1);
  });

  it("保存したダッシュボードへ「追加」: 待つ間は窓に「追加中…」、続けて押しても 1 つだけ足す", async () => {
    await draft("保存の試し 5");
    await page.click("#dashSave");
    await page.waitForSelector("#dashEdit", { timeout: 30_000 });
    await page.evaluate((panel) => {
      const d = (window as unknown as Win).__analysis.dash;
      d.adding.value = { panel: { ...(d.blankPanel("table") as object), ...panel, text: "SELECT 1 AS n" }, fromResult: false };
    }, text(""));
    await page.waitForSelector("#dashAddOk");
    const h = await hold("dashboards/save");
    await page.dblclick("#dashAddOk");
    await page.waitForSelector("#dashAddOk:has-text('追加中…')");
    await h.go();
    expect(h.asks()).toBe(1);
    expect(await page.locator("#dashAddOk").count()).toBe(0);
    expect(await state()).toMatchObject({ editing: false, panels: 2 });
  });

  it("パネルを消した・上の欄に置いたら、その場で下のパネルが詰まる。保存しても、開き直しても位置は変わらない", async () => {
    await page.evaluate((panel) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (id: string, box: object, more: object = {}) => ({ ...(d.blankPanel("text") as object), ...panel, id, title: id, ...box, ...more });
      d.create([
        p("a", { x: 0, y: 0, w: 6, h: 4 }), p("b", { x: 6, y: 0, w: 6, h: 4 }), p("c", { x: 0, y: 4, w: 6, h: 3 }), p("d", { x: 6, y: 4, w: 6, h: 5 }),
        // a に重ねたタブ
        p("t", { x: 0, y: 0, w: 6, h: 2 }, { stack: "a" }), p("e", { x: 0, y: 7, w: 6, h: 2 }),
        { ...(d.blankPanel("selector") as object), id: "s", title: "条件", x: 0, y: 9, w: 12, h: 1 }, p("f", { x: 0, y: 10, w: 12, h: 3 }),
      ], [], [], { title: "保存の試し 並び" });
    }, text("本文"));
    await page.waitForSelector("section[data-panel=f]");
    const boxes = () => page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      return Object.fromEntries((d.layout.value as { panels: { id: string; x: number; y: number; w: number; h: number; dock?: string; stack?: string }[] }).panels.map((p) => [p.id, p.dock || p.stack ? "格子の外" : [p.x, p.y, p.w, p.h]]));
    });
    /** 画面に出ている縦の順と位置（px）。 */
    const tops = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("section[data-panel]")].map((x) => [(x as HTMLElement).dataset.panel, Math.round((x as HTMLElement).offsetTop)])));
    // メニューの「削除」で消す: 下の d が上がる
    await page.hover("section[data-panel=b]");
    await page.click("section[data-panel=b] button[aria-label='パネル「b」の操作']");
    await page.click("[role=menuitem]:has-text('削除')");
    await expect.poll(boxes).toMatchObject({ a: [0, 0, 6, 4], c: [0, 4, 6, 3], d: [6, 0, 6, 5], e: [0, 7, 6, 2] });
    // 重ねたタブのあるパネルを消す: タブは消したパネルの所へ出て、下が詰まる
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.removePanel("a"));
    expect(await boxes()).toEqual({ t: [0, 0, 6, 2], c: [0, 2, 6, 3], d: [6, 0, 6, 5], e: [0, 5, 6, 2], s: [0, 7, 12, 1], f: [0, 8, 12, 3] });
    // 条件を上の欄に置く: 空いた段が詰まる。格子に戻すと、空いている所へ（ほかと重ならない）
    const dock = (at: string) => page.evaluate((at) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "s")!;
      d.putPanel({ ...p, dock: at });
    }, at);
    await dock("top");
    expect(await boxes()).toMatchObject({ s: "格子の外", f: [0, 7, 12, 3] });
    await dock("");
    expect(await boxes()).toMatchObject({ s: [0, 10, 12, 1], f: [0, 7, 12, 3] });
    // 元に戻す・やり直すは 1 回ずつ
    await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; for (let i = 0; i < 4; i++) d.undo(); });
    expect(Object.keys(await boxes()).sort()).toEqual(["a", "b", "c", "d", "e", "f", "s", "t"]);
    await page.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; for (let i = 0; i < 4; i++) d.redo(); });
    // 保存しても、見えていたとおり（上の欄が出て消えると、段の高さは少し遅れて画面に合う。落ち着いてから位置を読む）
    let at = await tops();
    await expect.poll(async () => { const was = JSON.stringify(at); await page.waitForTimeout(300); at = await tops(); return JSON.stringify(at) === was; }).toBe(true);
    const seen = await boxes();
    await page.click("#dashSave");
    await page.waitForSelector("#dashEdit", { timeout: 30_000 });
    expect(await boxes()).toEqual(seen);
    expect(await tops()).toEqual(at);
  });

  it("使っているデータを消して保存したパネルは、開き直しても「データ「…」なし」と出す（空白にしない）", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const table = (id: string, data: string, x: number) => ({ ...(d.blankPanel("table") as object), id, title: data, data, text: `SELECT * FROM "${data}"`, x, y: 0, w: 4, h: 4 });
      d.create([table("a", "残す", 0), table("b", "消す", 4)], ["残す", "消す"].map((name) => ({ name, lang: "sql", text: "SELECT 1 AS n", key: "" })), [], { title: "保存の試し 6" });
    });
    await page.waitForSelector("section[data-panel=b] table", { timeout: 30_000 });
    const why = "section[data-panel=b]:has-text('データ「消す」なし（「データ…」で追加）')";
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setDataDefs((d.layout.value as { data: { name: string }[] }).data.filter((x) => x.name !== "消す"), []);
    });
    await page.waitForSelector(why);
    await page.click("#dashSave");
    await page.waitForSelector("#dashEdit", { timeout: 30_000 });
    const id = (await state()).item!.id;
    await page.evaluate(async (id) => { const d = (window as unknown as Win).__analysis.dash; d.close(true); await d.open(id); }, id);
    await page.waitForSelector("section[data-panel=a] table", { timeout: 30_000 });
    await page.waitForSelector(why, { timeout: 5000 });
    // 残りのデータも消したとき（読むデータが 1 つもない）
    await page.click("#dashEdit");
    await page.evaluate(() => { (window as unknown as Win).__analysis.dash.setDataDefs([], []); });
    await page.click("#dashSave");
    await page.waitForSelector("#dashEdit", { timeout: 30_000 });
    await page.evaluate(async (id) => { const d = (window as unknown as Win).__analysis.dash; d.close(true); await d.open(id); }, id);
    await page.waitForSelector(why, { timeout: 5000 });
  });

  it("「データ…」で名前を変えると、つなぐ列・パネルの問い・重ねたレイヤー・指標も新しい名前に", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const table = (id: string, data: string, x: number, text: string) => ({ ...(d.blankPanel("table") as object), id, title: id, data, text, x, y: 0, w: 4, h: 4 });
      d.create(
        [table("a", "記録", 0, 'SELECT N AS "記録" FROM "記録"'), table("b", "画像", 4, "SELECT 画像.M, 指標(数) AS C FROM 画像 JOIN 記録 ON 記録.N = 画像.M")],
        [{ name: "記録", lang: "sql", text: "SELECT 1 AS N", key: "" }, { name: "画像", lang: "sql", text: "SELECT 1 AS M", key: "" }],
        [{ from: "記録", fromColumn: "N", to: "画像", toColumn: "M" }], { title: "保存の試し 7" },
      );
      d.setMetrics([{ name: "数", data: "画像", expr: "COUNT(*)", unit: "", digits: null, note: "" }]);
    });
    await page.waitForSelector("section[data-panel=b] table", { timeout: 30_000 });
    await page.click("#dashData");
    // 打つ途中で、ほかのデータと同じ名前を通る（画像 → 記録 → 記録の画像）
    const name = page.locator("[role=dialog] input[aria-label=データの名前]").nth(1);
    await name.fill("記録");
    await name.fill("記録の画像");
    const kind = page.locator("[role=dialog] select[aria-label=結合方法]");
    await kind.selectOption({ index: 1 });
    await kind.selectOption({ index: 0 });
    await page.click("#dataApply");
    await page.waitForSelector("#dataApply", { state: "detached" });
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string }[]; links: unknown[]; metrics: { data: string }[]; panels: { id: string; data: string; text: string }[] });
    expect(l.data.map((d) => d.name)).toEqual(["記録", "記録の画像"]);
    expect(l.links).toEqual([{ from: "記録", fromColumn: "N", to: "記録の画像", toColumn: "M" }]);
    expect(l.metrics.map((m) => m.data)).toEqual(["記録の画像"]);
    expect(l.panels.find((p) => p.id === "b")).toMatchObject({ data: "記録の画像", text: 'SELECT "記録の画像".M, 指標(数) AS C FROM "記録の画像" JOIN 記録 ON 記録.N = "記録の画像".M' });
    await page.waitForFunction(() => {
      const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string; answer?: { rows: unknown[] } }>;
      return ["a", "b"].every((id) => r[id]?.state === "done" && r[id].answer?.rows.length === 1);
    }, null, { timeout: 30_000 });
    expect(errors).toEqual([]);
  });

  it("開けなかった知らせは、「一覧を更新」で消える（つながったあとも残さない）", async () => {
    const cut = (route: Route) => route.abort();
    await page.route("**/mikage/dashboards/one?**", cut);
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.open("DB-NOTHERE1"));
    expect(await page.evaluate(() => (window as unknown as Win).__analysis.dash.openError.value)).not.toBe("");
    const said = (await page.evaluate(() => (window as unknown as Win).__analysis.dash.openError.value)) as string;
    await page.waitForSelector(`text=${JSON.stringify(said)}`);
    await page.unroute("**/mikage/dashboards/one?**", cut);
    await page.click("button:has-text('一覧を更新')");
    await expect.poll(() => page.getByText(said).count()).toBe(0);
  });

  it("入力の部品: MIKAGE の答えを待つ間は、部品の下に「MIKAGE の応答待ち…」", async () => {
    await page.click("#dashNew");
    await page.click("#dashAddPanel");
    await page.click("#addInput-handover");
    await page.waitForSelector("[data-part=handover] .makeMemo:enabled", { timeout: 60_000 });
    await page.waitForFunction(() => !document.querySelector(".inputWait"));
    let open = () => {};
    const gate = new Promise<void>((ok) => { open = ok; });
    await page.route("**/mikage/input/handover/**", async (route) => { await gate; await route.continue(); });
    await page.click("[data-part=handover] .makeMemo");
    await page.waitForSelector("[data-part=handover] .inputWait:has-text('MIKAGE の応答待ち…')");
    expect(await page.isDisabled("[data-part=handover] .makeMemo")).toBe(true);
    open();
    await page.waitForFunction(() => !document.querySelector(".inputWait"), null, { timeout: 30_000 });
    await page.unroute("**/mikage/input/handover/**");
  });

  it("ページは ArcGIS へ書かない・誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
