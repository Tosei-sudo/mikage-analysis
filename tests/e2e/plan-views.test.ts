// 撮像計画の表示の部品（2026-12-20）: 撮像の機会・次に撮れる日・入手時間の試算・衛星パスはページだけで計算する（MIKAGE の窓口は使わない）。
// 天空図は MIKAGE の表示の窓口（mikage/view/sky）が見通しの計算で出したものを描く。
// 衛星カタログ・センサーカタログ・別名・障害情報は模擬サーバーのサンプル（OPT-X1・X2 光学、SAR-Y1・Y2 SAR）を
// ページが読み（src/orbit/load.ts）、MIKAGE が同じ表を撮像計画のドックと同じに読んで同じ時刻から計算した答え
// （tests/e2e/plan_check.py）と、撮る回（衛星・モード・時刻）が同じかを見る。雲量の予報は模擬の設定ファイルになし（false）。
// 雲量マップはその間だけ既定のサービスにして、page.route で模擬の NOAA GFS（noaa.ts）と予報サービスを返す
// （予報ファイルは MIKAGE の mikage/tests/test_dash_views_cloud_map.py）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { gfsCell } from "../gfs-grib";
import { HOUR, type Noaa, mockNoaa } from "./noaa";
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

interface PyOp {
  time: number; satellite: string; mode: string; target: number; optical: boolean;
  /** いちばん早い地上局と、画像カタログに登録される見込み（標準・長め）。 */
  delivery: { station: string; registered: number; long: number } | null;
}
/** 受信の始まりは 1 秒まで探す（SGP4 の違いで、探す刻みもわずかにずれる）。 */
const NEAR = 2500;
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
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  // NOAA のまだない回（404）・届かないとき（雲量マップで試す）はブラウザが記す
  page.on("console", (m) => { if (m.type() === "error" && !m.location().url.includes("noaa-gfs")) errors.push(m.text()); });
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
      registered: Number(r.querySelector(".planRegistered")?.getAttribute("data-registered")),
    })));
    const py = await mikagePlan({ start, end, targets: [{ label: "地点", lon: 139.7, lat: 35.3 }] });
    expect(py.problems).toEqual([]);
    expect(py.ops.length).toBeGreaterThan(0);
    const key = (x: { satellite: string; mode: string; time: number }) => `${x.satellite}/${x.mode}`;
    expect(shown.map(key)).toEqual(py.ops.map(key));
    shown.forEach((x, i) => expect(Math.abs(x.time - py.ops[i].time)).toBeLessThan(150));
    // 登録見込み（地上局での受信・処理の工程から）も MIKAGE と同じ
    shown.forEach((x, i) => expect(Math.abs(x.registered - py.ops[i].delivery!.registered)).toBeLessThan(NEAR));
    expect(await box.locator(".planRegistered").first().getAttribute("title")).toMatch(/^標準\n受信: .+\n画像化処理: /);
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

  it("計算し直す: 障害情報を ArcGIS から読み直して計算に入れる（SQL の画面のキャッシュを使わない）", async () => {
    const box = page.locator(`section[data-panel=${accessId}]`);
    const before = await box.locator("tr.planRow").count();
    expect(before).toBeGreaterThan(0);
    // すべての衛星が止まっている障害情報を、模擬サーバーの答えに足す
    const url = await page.evaluate(() => {
      const v = ((window as unknown as Win).__analysis.S.cfg as { raw: { satelliteOutages: string | { url: string } } }).raw.satelliteOutages;
      return typeof v === "string" ? v : v.url;
    });
    const layer = (u: URL) => u.href.startsWith(`${url}/query`);
    await page.route(layer, async (route) => {
      const res = await route.fetch();
      const body = await res.json() as { features?: unknown[]; count?: number };
      const now = Date.now();
      body.features?.push(...["OPT-X1", "OPT-X2", "SAR-Y1", "SAR-Y2"].map((s, i) => ({
        attributes: { OBJECTID: 9000 + i, OUTAGE_ID: `e2e-${i}`, SAT_NAME: s, OUTAGE_REASON: "試験", START_TIME: now - 3600_000, EXPECTED_END: now + 30 * 86_400_000, STOP_IMAGING: 1 },
      })));
      if (typeof body.count === "number") body.count += 4;
      await route.fulfill({ response: res, json: body });
    });
    await box.getByRole("button", { name: "計算し直す" }).click();
    await expect.poll(() => box.locator(".planSummary").innerText().catch(() => ""), { timeout: 60_000 }).toContain("衛星の障害で除いた");
    expect(await box.locator("tr.planRow").count()).toBe(0);
    await page.unroute(layer);
    await box.getByRole("button", { name: "計算し直す" }).click();
    await expect.poll(() => box.locator("tr.planRow").count(), { timeout: 60_000 }).toBeGreaterThan(0);
  });

  it("計算を取消すと「計算」で始められ、対象を消すと前の結果も地図の重ねも消える", async () => {
    const box = page.locator(`section[data-panel=${accessId}]`);
    const typed = box.locator("input[aria-label='経度・緯度']");
    // 答えの来ないワーカーにして、違う地点の計算を始めて取消す
    await page.evaluate(() => {
      const w = window as unknown as { Worker: unknown; realWorker: unknown };
      w.realWorker = w.Worker;
      w.Worker = class { postMessage() { /* 答えない */ } terminate() { /* 何もない */ } };
    });
    await typed.fill("140.1, 35.6");
    await typed.press("Enter");
    await box.locator(".planBusy").getByRole("button", { name: "取消" }).click();
    await page.evaluate(() => { const w = window as unknown as { Worker: unknown; realWorker: unknown }; w.Worker = w.realWorker; });
    expect(await box.locator("tr.planRow").count()).toBe(0);
    await box.locator(".planGo").click();
    await box.locator("tr.planRow").first().waitFor({ timeout: 60_000 });
    await box.locator("tr.planRow").first().click();
    const legend = page.locator("section[data-panel=map] .mapLegend");
    await expect.poll(() => legend.innerText()).toContain("撮像範囲");
    await box.getByRole("button", { name: "消す" }).click();
    await expect.poll(() => box.locator("tr.planRow").count()).toBe(0);
    expect(await box.locator(".planSummary").count()).toBe(0);
    await expect.poll(async () => (await legend.count()) ? legend.innerText() : "").not.toContain("撮像範囲");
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
    // 撮れる回には、画像カタログに登録される見込みも
    expect(await box.locator(".nextRegistered[data-registered]").count()).toBe(cells.flat().filter((c) => c.time !== null).length);
    expect(await box.locator(".nextRegistered").first().innerText()).toMatch(/^登録見込み \d\d\/\d\d \d\d:\d\d$/);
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

  it("地域がなくなったら前の一覧と地図の色も消す。戻すと計算し直す", async () => {
    const box = page.locator("section[data-kind=view]").filter({ has: page.locator(".nextShot") });
    const count = await box.locator("tr.nextRow").count();
    const id = await box.getAttribute("data-panel");
    const text = (where: string) => page.evaluate(([pid, w]) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === pid)!;
      d.putPanel({ ...p, text: `SELECT * FROM "関心地域"${w}` });
    }, [id!, where]);
    // 「関心地域なし」と前の一覧が、ひとコマでもいっしょに出ないこと
    await box.evaluate((el) => {
      const w = window as unknown as { __both: number };
      w.__both = 0;
      new MutationObserver(() => {
        if (el.textContent?.includes("関心地域なし") && el.querySelector("tr.nextRow")) w.__both++;
      }).observe(el, { subtree: true, childList: true, characterData: true });
    });
    await text(" WHERE 1 = 0");
    await expect.poll(() => box.innerText()).toContain("関心地域なし");
    expect(await box.locator("tr.nextRow").count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __both: number }).__both)).toBe(0);
    const legend = page.locator("section[data-panel=map] .mapLegend");
    await expect.poll(async () => (await legend.count()) ? legend.innerText() : "").not.toContain("次に撮れる日");
    await text("");
    await expect.poll(() => box.locator("tr.nextRow").count(), { timeout: 60_000 }).toBe(count);
    // 前に選んだ地域は外れている（番号が同じ別の地域を選んだことにしない）
    expect(await box.locator("tr.nextRow[aria-selected=true]").count()).toBe(0);
  });
});

describe("入手時間の試算", () => {
  let id = "";
  const box = () => page.locator(`section[data-panel=${id}]`);
  const shots = () => box().locator("tr.trialShot").evaluateAll((rows) => rows.map((r) => ({
    time: Number(r.getAttribute("data-time")), satellite: r.getAttribute("data-sat") ?? "", station: r.getAttribute("data-station") ?? "",
    registered: Number(r.getAttribute("data-registered")), long: Number(r.getAttribute("data-long")),
  })));

  it("衛星ごとに使える地上局と処理の工程。地点を入れると、撮像 1 回ごとの登録見込みが MIKAGE と同じ", async () => {
    ({ id } = await addPart("delivery_trial"));
    expect((await layout()).panels.find((p) => p.id === id)).toMatchObject({ kind: "view", view: { part: "delivery_trial" }, title: "入手時間の試算", data: "関心地域" });
    // 対象の前から、流れは出る（受信・工程の分は表の値のまま）
    const flow = (sat: string) => box().locator(`tr.trialFlow[data-sat="${sat}"]`);
    await flow("OPT-X1").waitFor({ timeout: 60_000 });
    expect(await box().locator(".trialFlows thead").innerText()).toMatch(/衛星\s+使える地上局\s+受信\s+画像化処理\s+システム間転送\s+検疫\s+撮像から登録まで/);
    expect((await flow("OPT-X1").innerText()).split(/\s*[\n\t]\s*/).filter(Boolean)).toEqual([
      "OPT-X1", "光学・モック光学システム", "房総局", "北海道局", "5 分", "20 分（長め 45 分）", "15 分（長め 30 分）", "40 分（長め 90 分）", "08:00〜20:00", "対象を選ぶと計算",
    ]);
    // 衛星に登録した地上局があれば、システムの地上局は使わない
    expect(await flow("OPT-X2").locator(".trialStation").allInnerTexts()).toEqual(["北欧局"]);
    expect(await box().locator("tr.trialShot").count()).toBe(0);

    await box().locator("input[aria-label='経度・緯度']").fill("139.7, 35.3");
    await box().locator("input[aria-label='経度・緯度']").press("Enter");
    await box().locator("tr.trialShot").first().waitFor({ timeout: 60_000 });
    const summary = box().locator(".trialSummary");
    const [start, end] = [Number(await summary.getAttribute("data-start")), Number(await summary.getAttribute("data-end"))];
    expect(end - start).toBe(7 * 86_400_000);
    const py = await mikagePlan({ start, end, targets: [{ label: "地点", lon: 139.7, lat: 35.3 }] });
    // 同じ回のモード違いは 1 つに
    const want = py.ops.filter((x, i) => !py.ops.slice(0, i).some((y) => y.satellite === x.satellite && x.time - y.time < 600_000));
    const got = await shots();
    expect(got.map((x) => [x.satellite, x.station])).toEqual(want.map((x) => [x.satellite, x.delivery?.station ?? ""]));
    got.forEach((x, i) => {
      expect(Math.abs(x.time - want[i].time)).toBeLessThan(150);
      expect(Math.abs(x.registered - want[i].delivery!.registered)).toBeLessThan(NEAR);
      expect(Math.abs(x.long - want[i].delivery!.long)).toBeLessThan(NEAR);
    });
    expect(await flow("OPT-X1").locator(".trialResult").innerText()).toMatch(/^\d+ (時間|分)/);
  });

  it("地上局のチェックを外すと、その局なしで計算（登録内容は変わらない）。すべて外すと使う地上局なし", async () => {
    const flow = box().locator('tr.trialFlow[data-sat="OPT-X1"]');
    const own = async () => (await shots()).filter((x) => x.satellite === "OPT-X1");
    const before = await own();
    expect(before.length).toBeGreaterThan(0);
    const used = before[0].station;
    const [first, other] = [flow.locator(`.trialStation[data-station="${used}"]`), flow.locator(`.trialStation:not([data-station="${used}"])`)];
    await first.getByRole("checkbox").click();
    await expect.poll(async () => (await own())[0].station).not.toBe(used);
    const after = await own();
    after.forEach((x, i) => { if (x.station) expect(x.registered).toBeGreaterThanOrEqual(before[i].registered); });
    await other.getByRole("checkbox").click();
    await expect.poll(() => flow.locator(".trialResult").innerText()).toBe("使う地上局なし");
    expect((await own()).map((x) => x.station)).toEqual(before.map(() => ""));
    await first.getByRole("checkbox").click();
    await other.getByRole("checkbox").click();
    await expect.poll(own).toEqual(before);
  });

  it("回を押すと道のりと、撮像範囲・地上軌跡を地図に。見出しを押すと並べ替え", async () => {
    const legend = page.locator("section[data-panel=map] .mapLegend");
    await expect.poll(() => legend.innerText()).toContain("地上局");
    const row = box().locator("tr.trialShot").first();
    await row.click();
    await expect.poll(() => box().locator(".trialPath").innerText()).toMatch(/ 撮像 → .+局の上空 .+ → 受信の終わり .+ → 画像化処理 .+ → 登録 /);
    await expect.poll(() => legend.innerText()).toContain("地上軌跡");
    await row.click();
    await expect.poll(() => box().locator(".trialPath").count()).toBe(0);
    await expect.poll(() => legend.innerText()).not.toContain("地上軌跡");
    await box().getByRole("button", { name: "撮像から", exact: true }).click();
    const taken = (await shots()).map((x) => x.registered - x.time);
    expect(taken).toEqual([...taken].sort((a, b) => a - b));
    expect(await box().locator("th[aria-sort=ascending]").innerText()).toBe("撮像から");
  });

  it("TLE のない衛星は、決めた時刻に撮ったものとして（撮像から受信までの分は表の値）。地上局の表を読めなければその理由", async () => {
    const raw = await page.evaluate(() => ((window as unknown as Win).__analysis.S.cfg as { raw: Record<string, never> }).raw) as unknown as {
      satelliteCatalogs: { url: string }[]; groundStations: { url: string; links: string | { url: string } };
    };
    const links = typeof raw.groundStations.links === "string" ? raw.groundStations.links : raw.groundStations.links.url;
    const adding = (url: string, attributes: Record<string, unknown>) => page.route((u) => u.href.startsWith(`${url}/query`), async (route) => {
      const res = await route.fetch();
      const body = await res.json() as { features?: { attributes: Record<string, unknown> }[]; count?: number };
      if (body.features?.length) body.features.push({ attributes: { ...Object.fromEntries(Object.keys(body.features[0].attributes).map((k) => [k, null])), ...attributes } });
      if (typeof body.count === "number") body.count += 1;
      await route.fulfill({ response: res, json: body });
    });
    await adding(raw.satelliteCatalogs[0].url, { OBJECTID: 9001, SAT_ID: "SAT-009001", SAT_NAME: "TLEなし1", SENSOR_TYPE: "光学" });
    await adding(links, { OBJECTID: 9001, LINK_ID: "e2e", STATION_ID: "GS-000001", SAT_ID: "SAT-009001", RECEIVE_MIN: 5, WAIT_MIN: 90, WAIT_LONG_MIN: 120 });
    await box().getByRole("button", { name: "計算し直す" }).click();
    const flow = box().locator('tr.trialFlow[data-sat="TLEなし1"]');
    await flow.waitFor({ timeout: 60_000 });
    expect(await flow.innerText()).toContain("撮像から 90 分（長め 120 分）");
    // 10:00 撮像 + 90 分 + 受信 5 分 + 20・15・40 分
    expect(await flow.locator(".trialResult").innerText()).toBe("2 時間 50 分");
    const shot = box().locator('tr.trialShot[data-sat="TLEなし1"]');
    expect(await shot.innerText()).toMatch(/^\d\d\/\d\d 10:00（仮定）/);
    expect(await shot.innerText()).toContain("12:50");
    await page.unrouteAll({ behavior: "wait" });

    // 読めない: 試算はその理由、撮像の機会は登録見込みなしで計算する
    await page.route((u) => u.href.startsWith(`${raw.groundStations.url}/query`), (route) => route.fulfill({ json: { error: { code: 500, message: "模擬の誤り" } } }));
    await box().getByRole("button", { name: "計算し直す" }).click();
    await expect.poll(() => box().innerText(), { timeout: 60_000 }).toContain("地上局の取得に失敗");
    const { box: access } = await addPart("plan_access");
    await access.locator("input[aria-label='経度・緯度']").fill("139.7, 35.3");
    await access.locator("input[aria-label='経度・緯度']").press("Enter");
    await access.getByRole("button", { name: "計算し直す" }).click({ timeout: 60_000 });
    await expect.poll(() => access.innerText(), { timeout: 60_000 }).toContain("登録見込みなし（地上局の取得に失敗");
    await access.locator("tr.planRow").first().waitFor({ timeout: 60_000 });
    expect(await access.locator(".planRegistered").count()).toBe(0);
    await page.unrouteAll({ behavior: "wait" });
    await box().getByRole("button", { name: "計算し直す" }).click();
    await box().locator("tr.trialShot").first().waitFor({ timeout: 60_000 });
    const made = [id, await access.getAttribute("data-panel")];
    await page.evaluate((ids) => { for (const x of ids) (window as unknown as Win).__analysis.dash.removePanel(x); }, made);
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

  it("時刻の欄に年からキーで打てる。ページの時刻と連動しなければ、再生中に期間の表示へ変えると止まる", async () => {
    // 連動を外すと、この部品だけの時刻（今）に
    await page.evaluate((pid) => (window as unknown as Win).__analysis.dash.setClock(pid, false), (await box().getAttribute("data-panel"))!);
    await expect.poll(() => box().locator(".clockBadge").count()).toBe(0);
    expect(Math.abs((await atOf()) - Date.now())).toBeLessThan(120_000);
    const field = box().locator("input[aria-label=時刻]");
    // 欄の並び（年月日）は言葉で違う: 年・月・日・時・分の順に、その段だけ打つ
    await field.fill("2026-12-22T05:52");
    const typed = await field.evaluate((el) => {
      // 打っている途中（読めない日時）は空の値で input が来る。欄が前の値に戻されないこと
      const input = el as HTMLInputElement;
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      const seen: string[] = [];
      for (const v of ["", "0002-03-15T09:15", "0202-03-15T09:15", "2027-03-15T09:15"]) {
        set.call(input, v);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        seen.push(input.value);
      }
      return seen;
    });
    expect(typed).toEqual(["", "0002-03-15T09:15", "0202-03-15T09:15", "2027-03-15T09:15"]);
    expect(await atOf()).toBe(Date.UTC(2027, 2, 15, 0, 15));
    await box().locator(".passPlay").click();
    await expect.poll(atOf).toBeGreaterThan(Date.UTC(2027, 2, 15, 0, 15));
    const id = await box().getAttribute("data-panel");
    await page.evaluate((pid) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: { id: string; view?: object }[] }).panels.find((x) => x.id === pid)!;
      d.putPanel({ ...p, view: { ...p.view, opts: { mode: "range", days: 1 } } });
    }, id!);
    await expect.poll(() => box().locator(".passPlay").count()).toBe(0);
    const stopped = await atOf();
    await page.waitForTimeout(1200);
    expect(await atOf()).toBe(stopped);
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

describe("雲量マップ", () => {
  const box = () => page.locator("section[data-kind=view]").filter({ has: page.locator(".cloudMap") });
  const map2 = () => page.locator("section[data-panel=map2]");
  const bar = () => box().locator(".cloudTime");
  const atOf = async () => Number(await bar().getAttribute("data-at"));
  const drawn = () => expect.poll(() => bar().getAttribute("data-drawn"), { timeout: 20_000 }).toBe("1");
  /** 升の雲量は、時刻（時間）と升の場所で決まる。 */
  const coverAt = (time: number, cell: number) => ((time / HOUR) * 7 + Math.floor(cell / 1440) * 3 + (cell % 1440)) % 101;
  let noaa: Noaa;
  const points: URL[] = [];
  /** 予報サービス（点）: 今日の前の日の 0 時から 72 時刻。どの場所も 40 %。 */
  const first = Math.floor(Date.now() / HOUR) * 3600 - 24 * 3600;
  const config = (url: string, label: string) => page.evaluate(([u, l]) => {
    ((window as unknown as Win).__analysis.S.cfg as { raw: Record<string, unknown> }).raw.cloudForecast = u ? { url: u, label: l } : false;
  }, [url, label]);
  const cors = { "access-control-allow-origin": "*" };

  beforeAll(async () => {
    noaa = await mockNoaa(page, coverAt);
    await page.route(/open-meteo\.com|weather\.example/, async (route) => {
      const url = new URL(route.request().url());
      points.push(url);
      const lats = url.searchParams.get("latitude")!.split(",");
      const one = () => ({ hourly: { time: Array.from({ length: 72 }, (_, k) => first + k * 3600), cloud_cover: Array.from({ length: 72 }, () => 40) } });
      await route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(lats.length === 1 ? one() : lats.map(one)) });
    });
    // 上のテストの部品が地図に重ねた記録（衛星パスの帯・撮れる日の地域）は雲より先に吹き出しに出るので外す
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      for (const p of (d.layout.value as { panels: { id: string; kind: string }[] }).panels) if (p.kind === "view") d.removePanel(p.id);
    });
    // 地図だけのパネル（衛星パスで置いたもの。この部品だけ流すときは置く）
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      if ((d.layout.value as { panels: { id: string }[] }).panels.some((p) => p.id === "map2")) return;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "", link: "filter" };
      d.putPanel({ ...base, id: "map2", kind: "map", title: "地図だけ", x: 0, y: 30, w: 6, h: 8, text: "", mapOpts: { legend: true } });
    });
    await page.waitForSelector("section[data-panel=map2] .ol-viewport", { timeout: 60_000 });
    // 模擬の設定ファイルは雲量予報なし（false）: この部品の間だけ既定のサービスに
    await config("https://api.open-meteo.com/v1/forecast", "Open-Meteo");
  });
  afterAll(() => config("", ""));

  /** 地図の真ん中（から右へ dx px）の升の吹き出し: [雲量, 経度, 緯度]。 */
  const tipAt = async (dx = 0) => {
    const r = (await map2().locator(".ol-viewport").boundingBox())!;
    await page.mouse.move(r.x + r.width / 2 + dx + 3, r.y + r.height / 2 + 3);
    await page.mouse.move(r.x + r.width / 2 + dx, r.y + r.height / 2);
    const tip = map2().getByText(/雲量（%）: \d+/);
    await tip.waitFor({ timeout: 5_000 });
    return (await tip.innerText()).match(/雲量（%）: (\d+)\s+経度: (\S+)\s+緯度: (\S+)/)!.slice(1).map(Number);
  };
  /** 吹き出しの値は、ページの時刻の前後の予報から時刻の割合で（待つ間に進む分の ±2 %）。 */
  const right = async ([value, lon, lat]: number[]) => {
    const at = await atOf();
    const hour = Math.floor(at / HOUR) * HOUR;
    const [a, b] = [hour, hour + HOUR].map((t) => coverAt(t, gfsCell(lon, lat)));
    expect(Math.abs(value - (a + ((b - a) * (at - hour)) / HOUR))).toBeLessThanOrEqual(2);
  };

  it("既定では NOAA の GFS を元の格子（0.25°）で読み、今の雲量を前後の予報から内挿して地図に重ねる", async () => {
    expect(await (async () => { await page.click("#dashAddPanel"); const t = await page.locator("#addView-cloud_map").innerText(); await page.keyboard.press("Escape"); return t; })()).toBe("雲量マップ");
    const { id } = await addPart("cloud_map");
    expect((await layout()).panels.find((p) => p.id === id)).toMatchObject({ kind: "view", view: { part: "cloud_map" }, title: "雲量マップ" });
    await bar().waitFor({ timeout: 60_000 });
    await drawn();
    expect(await box().locator(".cloudSource").innerText()).toBe("NOAA GFS（予報の元の格子 0.25° のまま、世界全体）");
    const count = Number(await bar().getAttribute("data-count"));
    expect(await box().locator(".cloudStatus").innerText()).toMatch(new RegExp(`^NOAA GFS: 1440 × 721 升（0\\.25° 間隔）・${count} 時刻・予報の作成 .* UTC$`));
    expect(points).toEqual([]);
    // 回は新しい方から、最後の時刻の目次で確かめる。読むのは今の前後の時刻と、先に読む次の時刻だけ
    expect(noaa.asked.slice(0, 2)).toEqual([{ run: noaa.run + 6 * HOUR, hour: 384, index: true }, { run: noaa.run, hour: 384, index: true }]);
    const at = await atOf();
    expect(Math.abs(at - Date.now())).toBeLessThanOrEqual(60_000);
    const hour = Math.floor(at / HOUR) * HOUR;
    await expect.poll(() => new Set(noaa.asked.filter((x) => !x.index).map((x) => x.run + x.hour * HOUR))).toEqual(new Set([hour, hour + HOUR, hour + 2 * HOUR]));
    expect(await box().locator(".cloudWhen").innerText()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(await box().locator(".cloudFrom").innerText()).toMatch(/^\d{2}:00 と \d{2}:00 の予報から内挿・予報 \+\d+ h$/);
    // 地図の凡例に段（MIKAGE と同じ 0・30・60・100 %）
    await expect.poll(() => map2().locator(".mapLegend").innerText(), { timeout: 10_000 }).toContain("雲量 60 %");
    await right(await tipAt());
  });

  it("地図を動かしても取り直さず、元の升のまま。前後・スライダー・再生・今でページの時刻を送る", async () => {
    const before = noaa.asked.length;
    const r = (await map2().locator(".ol-viewport").boundingBox())!;
    const wheel = async (by: number, times: number) => {
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
      for (let i = 0; i < times; i++) {
        await page.mouse.wheel(0, by);
        await page.waitForTimeout(300);
      }
    };
    // 広く引いても、寄せても、吹き出しは 0.25° の升の値
    for (const [by, times] of [[400, 5], [-400, 9]]) {
      await wheel(by, times);
      const tip = await tipAt();
      expect([tip[1] % 0.25, tip[2] % 0.25].map(Math.abs)).toEqual([0, 0]);
      await right(tip);
    }
    expect(noaa.asked.length).toBe(before);
    expect(await box().locator(".cloudMoved").count()).toBe(0);
    // 次へ: 次の予報の時刻ちょうどへ（内挿なし）
    const hour = Math.floor((await atOf()) / HOUR) * HOUR;
    await box().locator(".cloudNext").click();
    await expect.poll(atOf).toBe(hour + HOUR);
    await drawn();
    expect(await box().locator(".cloudFrom").innerText()).toMatch(/^\d{2}:00 の予報・予報 \+\d+ h$/);
    await right(await tipAt());
    await box().locator(".cloudSlider").fill(String(hour + 9.5 * HOUR));
    await expect.poll(atOf).toBe(hour + 9.5 * HOUR);
    await drawn();
    await right(await tipAt());
    // 再生: 読めた時刻から次へ → 停止
    await box().locator(".cloudPlay").click();
    expect(await bar().getAttribute("data-playing")).toBe("1");
    await expect.poll(atOf, { timeout: 15_000 }).toBeGreaterThan(hour + 10 * HOUR);
    await box().locator(".cloudPlay").click();
    expect(await bar().getAttribute("data-playing")).toBe("0");
    await box().locator(".cloudNow").click();
    await expect.poll(async () => Math.abs((await atOf()) - Date.now())).toBeLessThan(60_000);
    // 一度読んだ時刻は読み直さない（テストの間に正時をまたぐと、まだ読んでいない次の時刻は読む）
    const read = noaa.asked.length;
    const had = new Set(noaa.asked.map((x) => `${x.run}+${x.hour}`));
    const runs = () => noaa.asked.slice(read).filter((x) => x.hour === 384).length;
    await drawn();
    await box().locator(".cloudLoad").click();
    await expect.poll(runs).toBe(2);
    await drawn();
    expect(noaa.asked.slice(read).filter((x) => x.hour !== 384 && had.has(`${x.run}+${x.hour}`))).toEqual([]);
  });

  it("3D マップにも、地面に貼って重ねる（吹き出しは元の升の値）", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const base = { title: "", lang: "sql", chart: null, map: [], number: null, body: "", script: "", pick: null, build: null, data: "", link: "filter" };
      d.putPanel({ ...base, id: "map3", kind: "map3d", title: "3D", x: 6, y: 30, w: 6, h: 8, text: "", mapOpts: { legend: true }, map3d: { view: { lon: 139.7, lat: 35.3, dist: 400_000, az: 0, el: 60 } } });
    });
    await page.waitForFunction(() => {
      const m = (window as unknown as { __analysis: { open3d?: Map<string, { state(): { busy: boolean; frames: number } }> } }).__analysis.open3d?.get("map3");
      return m && !m.state().busy && m.state().frames > 2;
    }, null, { timeout: 60_000 });
    const three = page.locator("section[data-panel=map3]");
    await three.scrollIntoViewIfNeeded();
    expect(await three.locator(".mapLegend").innerText()).toContain("雲量 60 %");
    const r = (await three.locator(".panelMap3d").boundingBox())!;
    const tip = three.getByText(/雲量（%）: \d+/);
    await expect.poll(async () => {
      await page.mouse.move(r.x + r.width / 2 + 9, r.y + r.height / 2);
      await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
      await page.waitForTimeout(200);
      return tip.count();
    }, { timeout: 10_000 }).toBe(1);
    const got = (await tip.innerText()).match(/雲量（%）: (\d+)\s+経度: (\S+)\s+緯度: (\S+)/)!.slice(1).map(Number);
    await right(got);
    expect([got[1], got[2]].map((v, i) => Math.abs(v - [139.7, 35.3][i]) < 1)).toEqual([true, true]);
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.removePanel("map3"));
  });

  it("NOAA に届かなければ設定のサービスに点で聞く。組織の予報サービスは、はじめから点で（地図を動かしたら「取得」）", async () => {
    noaa.up = false;
    await box().locator(".cloudLoad").click();
    await box().locator(".cloudInstead").waitFor({ timeout: 20_000 });
    expect(await box().locator(".cloudInstead").innerText()).toMatch(/^NOAA GFS に届かないため、Open-Meteo の予報を点で表示/);
    expect(await box().locator(".cloudSource").innerText()).toBe("Open-Meteo（地図の表示範囲を最大 20 × 20 点で取得）");
    expect(await box().locator(".cloudStatus").innerText()).toMatch(/^Open-Meteo: \d+ × \d+ 点（[\d.]+° 間隔）・72 時刻$/);
    for (const u of points) {
      expect(u.searchParams.get("latitude")!.split(",").length).toBeLessThanOrEqual(50);
      expect(u.searchParams.get("hourly")).toBe("cloud_cover");
      expect(u.searchParams.get("forecast_days")).toBe("16");
    }
    await drawn();
    expect((await tipAt())[0]).toBe(40);
    // 範囲から外れたら印 → 取得で取り直す
    const r = (await map2().locator(".ol-viewport").boundingBox())!;
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await expect.poll(async () => {
      await page.mouse.wheel(0, 300);
      return box().locator(".cloudMoved").count();
    }, { timeout: 10_000, interval: 400 }).toBe(1);
    noaa.up = true;
    await box().locator(".cloudLoad").click();
    await expect.poll(() => box().locator(".cloudInstead").count(), { timeout: 20_000 }).toBe(0);
    expect(await box().locator(".cloudStatus").innerText()).toMatch(/^NOAA GFS: 1440 × 721 升/);
    // 組織の予報サービス
    const id = (await layout()).panels.find((p) => (p as { view?: { part: string } }).view?.part === "cloud_map")!.id;
    await page.evaluate((x) => (window as unknown as Win).__analysis.dash.removePanel(x), id);
    await config("https://weather.example/v1/forecast", "庁内の予報");
    const before = noaa.asked.length;
    points.length = 0;
    await addPart("cloud_map");
    await bar().waitFor({ timeout: 20_000 });
    expect(await box().locator(".cloudSource").innerText()).toBe("庁内の予報（地図の表示範囲を最大 20 × 20 点で取得）");
    expect(new Set(points.map((u) => u.hostname))).toEqual(new Set(["weather.example"]));
    expect(noaa.asked.length).toBe(before);
  });
});

describe("全体", () => {
  it("書き込みなし・エラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
