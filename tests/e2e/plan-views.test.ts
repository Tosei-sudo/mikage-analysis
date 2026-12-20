// 撮像計画の表示の部品（2026-12-20）: 撮像の機会・次に撮れる日・衛星パスはページだけで計算する（MIKAGE の窓口は使わない）。
// 天空図は MIKAGE の表示の窓口（mikage/view/sky）が見通しの計算で出したものを描く。
// 衛星カタログ・センサーカタログ・別名・障害情報は模擬サーバーのサンプル（OPT-X1・X2 光学、SAR-Y1・Y2 SAR）を
// ページが読み（src/orbit/load.ts）、MIKAGE が同じ表を撮像計画のドックと同じに読んで同じ時刻から計算した答え
// （tests/e2e/plan_check.py）と、撮る回（衛星・モード・時刻）が同じかを見る。雲量の予報は設定ファイルになし（模擬）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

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
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/\S+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

interface PyOp { time: number; satellite: string; mode: string; target: number; optical: boolean }
interface PyPlan { satellites: string[]; problems: string[]; ops: PyOp[]; outaged: number }

/** MIKAGE（の撮像計画）が模擬サーバーの表を読んで計算した撮像の機会。 */
function mikagePlan(ask: { start: number; end: number; targets: { label: string; lon: number; lat: number }[] }): Promise<PyPlan> {
  return new Promise((ok, fail) => {
    const py = spawn(PYTHON, [join(__dirname, "plan_check.py")], { env: { ...process.env, MIKAGE_DIR: DIR }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    py.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    py.stderr.on("data", (b: Buffer) => { err += b.toString(); });
    py.on("exit", (code) => (code === 0 ? ok(JSON.parse(out) as PyPlan) : fail(new Error(`plan_check.py（${code}）: ${err}`))));
    py.stdin.end(JSON.stringify({ config: inject("config"), ...ask }));
  });
}

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as {
  data: { name: string; text: string }[]; panels: { id: string; kind: string; title: string; data: string; view?: { part: string; opts?: Record<string, unknown> } }[];
});
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running");
}, null, { timeout: 60_000 });

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.click("#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

/** 「パネルを追加 ▸ MIKAGE の表示: 撮像計画」から部品を足す。 */
async function addPart(id: string) {
  const before = (await layout()).panels.map((p) => p.id);
  await page.click("#dashAddPanel");
  await page.click(`#addView-${id}`);
  await page.waitForFunction((had) => {
    const l = (window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string }[] };
    return l.panels.some((p) => !had.includes(p.id));
  }, before);
  const p = (await layout()).panels.find((x) => !before.includes(x.id))!;
  return { id: p.id, box: page.locator(`section[data-panel=${p.id}]`) };
}

let accessId = "";

describe("撮像の機会", () => {
  it("パネルを追加 ▸ MIKAGE の表示: 撮像計画 ▸ 撮像の機会。地点を入れると、MIKAGE と同じ回（衛星・モード・時刻）", async () => {
    const menu = page.locator("#dashAddPanel");
    await menu.click();
    expect(await page.locator("[role=menu]").innerText()).toContain("MIKAGE の表示: 撮像計画");
    expect(await page.locator("#addView-plan_access").innerText()).toBe("撮像の機会");
    expect(await page.locator("#addView-next_shot").innerText()).toBe("次に撮れる日");
    await page.keyboard.press("Escape");
    const { id, box } = await addPart("plan_access");
    accessId = id;
    const l = await layout();
    // 対象の関心地域のデータ（関心地域の表）を足す
    expect(l.data.map((d) => d.name)).toContain("関心地域");
    expect(l.panels.find((p) => p.id === id)).toMatchObject({ kind: "view", view: { part: "plan_access" }, title: "撮像の機会" });
    await box.locator("input[aria-label='経度・緯度']").fill("139.7, 35.3");
    await box.locator("input[aria-label='経度・緯度']").press("Enter");
    await box.locator(".planCount").waitFor({ timeout: 60_000 });
    expect(await box.locator(".planTarget").innerText()).toContain("139.70000, 35.30000");
    const summary = box.locator(".planSummary");
    const start = Number(await summary.getAttribute("data-start"));
    const end = Number(await summary.getAttribute("data-end"));
    expect(end - start).toBe(3 * 86_400_000);
    const shown = await box.locator("tr.planRow").evaluateAll((rows) => rows.map((r) => ({
      time: Number(r.getAttribute("data-time")), satellite: r.getAttribute("data-sat") ?? "", mode: r.getAttribute("data-mode") ?? "",
    })));
    const py = await mikagePlan({ start, end, targets: [{ label: "地点", lon: 139.7, lat: 35.3 }] });
    expect(py.problems).toEqual([]);
    expect(py.ops.length).toBeGreaterThan(0);
    const key = (x: { satellite: string; mode: string; time: number }) => `${x.satellite}/${x.mode}`;
    expect(shown.map(key)).toEqual(py.ops.map(key));
    shown.forEach((x, i) => expect(Math.abs(x.time - py.ops[i].time)).toBeLessThan(150));
    const optical = py.ops.filter((x) => x.optical).length;
    const sar = py.ops.length - optical;
    const counts = [optical ? `光学 ${optical}` : "", sar ? `SAR ${sar}` : ""].filter(Boolean);
    const text = await box.locator(".planCount").innerText();
    expect(text).toMatch(new RegExp(`^撮像の機会 ${py.ops.length} 回（`));
    for (const c of counts) expect(text).toContain(c);
    expect(await summary.innerText()).toContain(`${py.satellites.length} 機`);
    // 衛星 × 時刻の帯: 1 パス 1 本（同じ衛星・同じ時刻のモード違いは 1 本に）
    const passes = new Set(py.ops.map((x) => `${x.satellite}/${Math.round(x.time / 60_000)}`));
    expect(await box.locator(".planTimeline rect.planBar").count()).toBe(passes.size);
  });

  it("回を押すと選び、撮像範囲・地上軌跡・届く範囲の縁をダッシュボードの地図に重ねる（帯からも）", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null };
      d.putPanel({ ...base, id: "map", kind: "map", title: "地図", x: 8, y: 0, w: 4, h: 9, data: "関心地域", link: "highlight", text: 'SELECT * FROM "関心地域"', mapOpts: { legend: true } });
    });
    await page.waitForSelector("section[data-panel=map] .ol-viewport", { timeout: 60_000 });
    await settled();
    const box = page.locator(`section[data-panel=${accessId}]`);
    const first = box.locator("tr.planRow").first();
    await first.click();
    await expect.poll(() => first.getAttribute("aria-selected")).toBe("true");
    const legend = page.locator("section[data-panel=map] .mapLegend");
    await expect.poll(() => legend.innerText(), { timeout: 10_000 }).toContain("撮像範囲");
    expect(await legend.innerText()).toContain("地上軌跡");
    expect(await legend.innerText()).toContain("届く範囲の縁");
    // もう一度押すと外し、地図からも消える
    await first.click();
    await expect.poll(() => first.getAttribute("aria-selected")).toBe("false");
    await expect.poll(async () => (await legend.count()) ? legend.innerText() : "").not.toContain("撮像範囲");
    // 帯を押しても同じ回
    const op = await first.getAttribute("data-op");
    await box.locator(`.planTimeline rect.planBar[data-ops~="${op}"]`).click();
    await expect.poll(() => first.getAttribute("aria-selected")).toBe("true");
    await expect.poll(() => legend.innerText()).toContain("撮像範囲");
  });
});

describe("次に撮れる日", () => {
  it("関心地域ごとに次に撮れる日を光学・SAR に分けて（待ちの長い順）。地図を待ちの長さで色分け", async () => {
    const { id, box } = await addPart("next_shot");
    const l = await layout();
    const panel = l.panels.find((p) => p.id === id)!;
    // 撮像の機会が足した「関心地域」のデータを使う
    expect(panel.data).toBe("関心地域");
    expect(l.data.filter((d) => d.name.startsWith("関心地域"))).toHaveLength(1);
    await box.locator(".nextSummary").waitFor({ timeout: 60_000 });
    await settled();
    const areas = (await page.evaluate((pid) => {
      const r = ((window as unknown as Win).__analysis.dash.results.value as Record<string, { answer?: { columns: string[]; rows: unknown[][] } }>)[pid];
      const a = r.answer!;
      const s = a.columns.findIndex((c) => /^SHAPE$/i.test(c));
      return a.rows.filter((x) => typeof x[s] === "string" && x[s]).length;
    }, id));
    expect(areas).toBeGreaterThan(0);
    const rows = box.locator("tr.nextRow");
    expect(await rows.count()).toBe(areas);
    expect(await box.locator(".nextSummary").innerText()).toContain(`関心地域 ${areas} か所`);
    const start = Number(await box.locator(".nextSummary").getAttribute("data-start"));
    // 各地域: 光学と SAR の次の回（なければ「期間内なし」）。待ちの段は時刻と合う
    const cells = await rows.evaluateAll((list) => list.map((r) => [...r.querySelectorAll("[data-wait]")].map((c) => ({
      wait: c.getAttribute("data-wait") ?? "", time: c.getAttribute("data-time") ? Number(c.getAttribute("data-time")) : null,
    }))));
    const classOf = (t: number | null) => (t === null ? "期間内なし" : t - start <= 86_400_000 ? "24 時間以内" : t - start <= 3 * 86_400_000 ? "3 日以内" : "それより先");
    for (const [optical, sar] of cells) {
      for (const c of [optical, sar]) {
        expect(c.wait).toBe(classOf(c.time));
        if (c.time !== null) expect(c.time).toBeGreaterThanOrEqual(start);
      }
    }
    // 待ちの長い順（早いほう。なしがいちばん長い）
    const waits = cells.map(([o, s]) => Math.min(o.time ?? Infinity, s.time ?? Infinity));
    expect([...waits].sort((a, b) => b - a)).toEqual(waits);
    // 地図: 待ちの段で色分け（凡例）
    const legend = page.locator("section[data-panel=map] .mapLegend");
    await expect.poll(() => legend.innerText(), { timeout: 10_000 }).toContain("次に撮れる日");
    const classes = new Set(cells.map(([o, s]) => classOf(Math.min(o.time ?? Infinity, s.time ?? Infinity) === Infinity ? null : Math.min(o.time ?? Infinity, s.time ?? Infinity))));
    for (const c of classes) expect(await legend.innerText()).toContain(c);
  });

  it("並べ方を名前の順に。地域を押すとその地域を地図で選ぶ", async () => {
    const box = page.locator("section[data-kind=view]").filter({ has: page.locator(".nextShot") });
    await box.locator("select[aria-label=並べ方]").selectOption("name");
    const labels = await box.locator("tr.nextRow").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-label") ?? ""));
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, "ja", { numeric: true })));
    const row = box.locator("tr.nextRow").first();
    await row.click();
    await expect.poll(() => row.getAttribute("aria-selected")).toBe("true");
  });
});

/** MIKAGE（の衛星パス）が同じ表を読み、同じ時点の前後で計算した一覧の行（衛星・位置・高度・軌道・撮像可能な範囲）。 */
function mikagePass(ask: { at: number; window: number; names?: string[] }): Promise<string[][]> {
  return new Promise((ok, fail) => {
    const py = spawn(PYTHON, [join(__dirname, "plan_check.py")], { env: { ...process.env, MIKAGE_DIR: DIR }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    py.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    py.stderr.on("data", (b: Buffer) => { err += b.toString(); });
    py.on("exit", (code) => (code === 0 ? ok((JSON.parse(out) as { rows: string[][] }).rows) : fail(new Error(`plan_check.py（${code}）: ${err}`))));
    py.stdin.end(JSON.stringify({ config: inject("config"), pass: ask }));
  });
}

describe("衛星パス", () => {
  const box = () => page.locator("section[data-kind=view]").filter({ has: page.locator(".satPass") });
  const shownRows = () => box().locator("tr.passRow").evaluateAll((rows) => rows.map((r) => [...r.querySelectorAll("td")].map((c) => (c as HTMLElement).innerText.trim())));
  const atOf = async () => Number(await box().locator(".passTime").getAttribute("data-at"));

  it("時点の前後 50 分の地上軌跡と撮像可能な範囲（1 機 1 つ）。一覧の行は MIKAGE と同じ。問いのない地図にも重ねる", async () => {
    expect(await (async () => { await page.click("#dashAddPanel"); const t = await page.locator("#addView-sat_pass").innerText(); await page.keyboard.press("Escape"); return t; })()).toBe("衛星パス");
    const { id } = await addPart("sat_pass");
    const l = await layout();
    expect(l.panels.find((p) => p.id === id)).toMatchObject({ kind: "view", view: { part: "sat_pass" }, title: "衛星パス", data: "衛星" });
    await box().locator(".passCount").waitFor({ timeout: 60_000 });
    // 既定は今の時刻に追従。› で 50 分後へ（追従をやめる）
    expect(await box().locator(".passTime").getAttribute("data-following")).toBe("1");
    const now = await atOf();
    await box().locator(".passNext").click();
    await expect.poll(() => box().locator(".passTime").getAttribute("data-following")).toBe("0");
    const at = await atOf();
    expect(at - now).toBe(50 * 60_000);
    expect(Number(await box().locator(".passTime").getAttribute("data-start"))).toBe(at - 50 * 60_000);
    expect(Number(await box().locator(".passTime").getAttribute("data-end"))).toBe(at + 50 * 60_000);
    const shown = await shownRows();
    const py = await mikagePass({ at, window: 50 });
    expect(py.length).toBeGreaterThan(1);
    expect(shown).toEqual(py);
    expect(await box().locator(".passCount").innerText()).toBe(`${py.length} 機の軌跡と撮像可能な範囲`);
    // 地図（関心地域の地図）に重ねる: 凡例に衛星ごとの色
    const legend = page.locator("section[data-panel=map] .mapLegend");
    await expect.poll(() => legend.innerText(), { timeout: 10_000 }).toContain("衛星パス");
    for (const r of py) expect(await legend.innerText()).toContain(r[0]);
    // 問いのない地図: 表示の部品が重ねるものだけ描く
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "", link: "filter" };
      d.putPanel({ ...base, id: "map2", kind: "map", title: "地図だけ", x: 0, y: 30, w: 6, h: 8, text: "", mapOpts: { legend: true } });
    });
    await page.waitForSelector("section[data-panel=map2] .ol-viewport", { timeout: 60_000 });
    await expect.poll(() => page.locator("section[data-panel=map2] .mapLegend").innerText(), { timeout: 10_000 }).toContain("衛星パス");
    expect(await page.locator("section[data-panel=map2]").innerText()).not.toContain("該当する記録なし");
  });

  it("‹ で 50 分前へ。行を押すとその衛星を地図で選ぶ。ほかのパネル（ここ）で衛星を選ぶとその衛星だけ", async () => {
    const before = await atOf();
    await box().locator(".passPrev").click();
    await expect.poll(atOf).toBe(before - 50 * 60_000);
    const row = box().locator("tr.passRow").first();
    await row.click();
    await expect.poll(() => row.getAttribute("aria-selected")).toBe("true");
    await box().locator("select[aria-label=対象の衛星]").selectOption("SAR-Y1");
    await expect.poll(() => box().locator("tr.passRow").count()).toBe(1);
    expect(await box().locator(".passCount").innerText()).toContain("（選んだ衛星）");
    expect(await shownRows()).toEqual(await mikagePass({ at: before - 50 * 60_000, window: 50, names: ["SAR-Y1"] }));
  });
});

/** MIKAGE の表示の窓口「天空図」にそのまま聞いた答え。 */
function mikageSky(body: Record<string, unknown>): Promise<{ status: number; passes: { time: number; satellite: string; inside: boolean }[]; window: { rows: unknown[]; text: string } }> {
  return new Promise((ok, fail) => {
    const py = spawn(PYTHON, [join(__dirname, "plan_check.py")], { env: { ...process.env, MIKAGE_DIR: DIR }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    py.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    py.stderr.on("data", (b: Buffer) => { err += b.toString(); });
    py.on("exit", (code) => (code === 0 ? ok(JSON.parse(out)) : fail(new Error(`plan_check.py（${code}）: ${err}`))));
    py.stdin.end(JSON.stringify({ config: inject("config"), sky: body }));
  });
}

describe("天空図", () => {
  it("MIKAGE の表示: 撮像計画 ▸ 天空図。見通しの対象を選ぶと、MIKAGE が計算した窓と撮像機会を図と見出しに", async () => {
    const { id, box } = await addPart("sky");
    const l = await layout();
    expect(l.panels.find((p) => p.id === id)).toMatchObject({ kind: "view", view: { part: "sky" }, title: "天空図", data: "見通しの対象" });
    const pick = box.locator("select[aria-label=対象の見通しの対象]");
    await pick.waitFor({ timeout: 60_000 });
    const target = await pick.locator("option").nth(1).getAttribute("value");
    await pick.selectOption(target!);
    await box.locator(".skySummary").waitFor({ timeout: 60_000 });
    const start = Number(await box.locator(".skySummary").getAttribute("data-start"));
    const end = Number(await box.locator(".skySummary").getAttribute("data-end"));
    expect(end - start).toBe(7 * 86_400_000);
    const py = await mikageSky({ target, start, days: 7 });
    expect(py.status).toBe(200);
    const inside = py.passes.filter((p) => p.inside).length;
    expect(await box.locator(".skySummary").innerText()).toMatch(new RegExp(`^撮像機会 ${py.passes.length} 回のうち、窓に入るのは ${inside} 回`));
    // 図: 窓（MIKAGE の行の数）と、回ごとの点（窓に入る回は橙）
    expect(Number(await box.locator("path.skyWindow").getAttribute("data-rows"))).toBe(py.window.rows.length);
    expect(py.window.rows.length).toBeGreaterThan(0);
    expect(await box.locator("circle.skyDot").count()).toBe(py.passes.length);
    expect(await box.locator("circle.skyDot[data-inside='1']").count()).toBe(inside);
    expect(await box.innerText()).toContain(py.window.text);
    // 一覧: 窓に入る回（なければその旨）。窓の外の回も出すと、全部の回が MIKAGE と同じ順に
    if (!inside) expect(await box.locator(".skyNone").innerText()).toContain("窓に入る回なし");
    await page.evaluate((pid) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string; view?: { part: string; opts?: Record<string, unknown> } }[] }).panels.find((x) => x.id === pid)!;
      d.putPanel({ ...p, view: { ...p.view!, opts: { outside: true } } });
    }, id);
    await expect.poll(() => box.locator("tr.skyRow").count(), { timeout: 30_000 }).toBe(py.passes.length);
    const rows = await box.locator("tr.skyRow").evaluateAll((list) => list.map((r) => [Number(r.getAttribute("data-time")), r.getAttribute("data-sat")]));
    expect(rows).toEqual(py.passes.map((p) => [p.time, p.satellite]));
    // 回を押すと図の点を示す
    const row = box.locator("tr.skyRow").first();
    await row.click();
    await expect.poll(() => row.getAttribute("aria-selected")).toBe("true");
    expect(await box.locator(`circle.skyDot[r='6']`).count()).toBe(1);
  });
});

describe("全体", () => {
  it("書き込みなし・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
