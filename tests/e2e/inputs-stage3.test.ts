// ダッシュボードの入力の部品（手元用, 2026-12-19）の 3 段目: 観測記録の直し・通報・撮像依頼（簡易）・衛星の障害情報。
// MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの。入力の窓口は PlainInputEnv）から開く。
// 書くのは MIKAGE（模擬サーバーの表に MIKAGE の関数で）。このページは ArcGIS へ書かない（notARead）。
// 模擬サーバーのデータはほかの e2e と共有なので、書いたものは最後に戻す（テストから模擬サーバーへ直接。ページは書かない）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fetchAsPage, notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** 入力の窓口へ送った頼み（部品/住所）。 */
const asked: string[] = [];
/** 最後に戻すこと（テストから模擬サーバーへ）。 */
const undo: (() => Promise<unknown>)[] = [];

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
const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as {
  data: { name: string; text: string }[]; panels: { id: string; kind: string; title: string; data: string; input?: { part: string } }[]; use?: string;
});
const panelOf = async (part: string) => {
  const p = (await layout()).panels.find((x) => x.kind === "input" && x.input?.part === part)!;
  return page.locator(`section[data-panel=${p.id}]`);
};

type Row = Record<string, string | number | null>;
/** 模擬サーバーの表の行（Observations/0 観測記録・Alerts/2 通報記録・Requests/0 撮像依頼・Satellites/3 衛星の障害情報）。 */
async function rows(layer: string, where = "1=1"): Promise<Row[]> {
  const r = await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Row }[] }).features.map((f) => f.attributes);
}
/** 模擬サーバーへ直接（後片付けだけ。ページは書かない）。 */
async function edit(layer: string, op: "updateFeatures" | "deleteFeatures", form: Record<string, string>): Promise<void> {
  const r = await fetch(`${REST}/${layer}/${op}`, { method: "POST", body: new URLSearchParams({ ...form, f: "json" }) });
  if (!r.ok) throw new Error(`${layer}/${op}: ${r.status}`);
}
const lastId = async (layer: string) => Math.max(0, ...(await rows(layer)).map((x) => Number(x.OBJECTID)));

async function addInput(part: string): Promise<void> {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${part}`);
  await page.locator(`section[data-kind=input] [data-part=${part}]`).waitFor({ timeout: 60_000 });
}
/** ここで観測記録を選ぶ（ほかのパネルで選んでいないとき）。n 番目（1〜）の記録の ID。 */
async function pickRecord(box: Awaited<ReturnType<typeof panelOf>>, n = 1): Promise<string> {
  const pick = box.locator("select[aria-label=対象の観測記録]");
  await pick.locator("option").nth(n).waitFor({ state: "attached", timeout: 60_000 });
  const id = (await pick.locator("option").nth(n).getAttribute("value"))!;
  await pick.selectOption(id);
  return id;
}

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
    const m = /\/mikage\/input\/(.+)$/.exec(r.url());
    if (m) asked.push(m[1]);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  for (const f of undo.reverse()) await f().catch(() => undefined);
  await browser?.close();
  server?.kill();
});

describe("入力の部品（3 段目）", () => {
  it("パネルを追加 ▸ MIKAGE の入力: 3 段目の 4 部品", async () => {
    await page.click("#dashAddPanel");
    const names = await page.locator(".mikageInput").allTextContents();
    expect(names).toEqual(expect.arrayContaining(["観測記録の編集", "通報", "撮像依頼（簡易）", "衛星の障害情報"]));
    await page.keyboard.press("Escape");
  });

  it("観測記録の直し: 選んだ記録の確度と備考を変えて保存。MIKAGE が観測記録の表に書く", async () => {
    await addInput("obs_edit");
    expect((await layout()).data.map((d) => d.name)).toContain("観測記録");
    const box = await panelOf("obs_edit");
    const id = await pickRecord(box);
    const [before] = await rows("Observations/FeatureServer/0", `OBS_ID='${id}'`);
    undo.push(() => edit("Observations/FeatureServer/0", "updateFeatures", {
      features: JSON.stringify([{ attributes: { OBJECTID: before.OBJECTID, CONFIDENCE: before.CONFIDENCE, NOTE: before.NOTE, UPDATED_BY: before.UPDATED_BY } }]),
    }));
    await box.locator(`.obsEditRecords li[data-record='${id}']`).waitFor({ timeout: 60_000 });
    const sure = box.locator("select[aria-label=確度]");
    const options = (await sure.locator("option").allTextContents()).slice(1);
    const to = options.find((o) => o !== before.CONFIDENCE)!;
    expect(to).toBeTruthy();
    await sure.selectOption(to);
    await box.locator("label.check", { hasText: "書き換える" }).click();
    await box.locator("textarea[aria-label=備考]").fill("e2e の直し");
    await box.locator(".saveObsEdit").click();
    await expect.poll(async () => (await rows("Observations/FeatureServer/0", `OBS_ID='${id}'`)).map((x) => [x.CONFIDENCE, x.NOTE]), { timeout: 30_000 })
      .toEqual([[to, "e2e の直し"]]);
    await expect.poll(() => box.locator(".obsEditSaid").textContent(), { timeout: 30_000 }).toContain("1 件");
    // 読み直した一覧に新しい確度
    await expect.poll(() => box.locator(`.obsEditRecords li[data-record='${id}']`).textContent(), { timeout: 30_000 }).toContain(to);
    expect(asked).toEqual(expect.arrayContaining(["obs_edit/records", "obs_edit/save"]));
  });

  it("通報: 選んだ記録を通報の行にして、記録してコピー。MIKAGE が通報の表に書き、通報済みになる", async () => {
    await addInput("alert");
    const box = await panelOf("alert");
    const id = await pickRecord(box, 2);
    undo.push(() => edit("Alerts/FeatureServer/2", "deleteFeatures", { where: `OBS_ID='${id}'` }));
    const line = box.locator(".alertLine").first();
    await line.waitFor({ timeout: 60_000 });
    expect(await line.inputValue()).not.toBe("");
    expect(await box.locator(".reportedMark").count()).toBe(0);
    await line.fill(`${await line.inputValue()}（e2e）`);
    await box.locator(".sendAlert").click();
    await expect.poll(async () => (await rows("Alerts/FeatureServer/2", `OBS_ID='${id}'`)).map((x) => String(x.TEXT).endsWith("（e2e）")), { timeout: 30_000 })
      .toEqual([true]);
    await expect.poll(() => box.locator(".alertSaid").textContent(), { timeout: 30_000 }).toContain("通報の表に 1 件");
    await box.locator(".reportedMark").first().waitFor({ timeout: 30_000 });
    // 記録せずにコピー: 表は増えない
    await box.locator(".copyAlert").click();
    await expect.poll(() => box.locator(".alertSaid").textContent(), { timeout: 30_000 }).toContain("記録せず");
    expect((await rows("Alerts/FeatureServer/2", `OBS_ID='${id}'`)).length).toBe(1);
  });

  it("通報: 近くの地域の名前を使った行は、色を付けて方向と距離を出す（行の文はそのまま）", async () => {
    // サンプルの書式には近傍の限度（nearKm）がないので、MIKAGE の返事に足す（計算は MIKAGE の tests/test_dash_inputs_alert.py）
    const lines = "**/mikage/input/alert/lines*";
    await page.route(lines, async (route) => {
      const res = await fetchAsPage(route);
      const v = await res.json();
      await route.fulfill({ response: res, json: { ...v, items: v.items.map((x: object) => ({ ...x, near: ["横須賀港の北東 3.2 km"] })) } });
    });
    try {
      // 上で足した部品で、もう 1 つの記録を選ぶ（サンプルの記録は 2 件）
      const box = await panelOf("alert");
      await pickRecord(box, 1);
      await box.locator(".nearNote").first().waitFor({ timeout: 60_000 });
      expect(await box.locator("li.nearLine").count()).toBe(1);
      expect(await box.locator(".nearNote").textContent()).toContain("横須賀港の北東 3.2 km");
      expect(await box.locator(".alertCount").textContent()).toContain("近傍の地域を使った行 1 件");
      expect(await box.locator(".alertLine").first().inputValue()).not.toContain("北東");
      expect(await box.locator(".nearCountryNote").count()).toBe(0);
    } finally {
      await page.unroute(lines);
    }
    // 国だけが近傍の行: 色を付けず、件数にも数えない
    await page.route(lines, async (route) => {
      const res = await fetchAsPage(route);
      const v = await res.json();
      await route.fulfill({ response: res, json: { ...v, items: v.items.map((x: object) => ({ ...x, near: [], nearCountry: ["日本の東 12 km"] })) } });
    });
    try {
      const box = await panelOf("alert");
      await pickRecord(box, 2);
      await box.locator(".nearCountryNote").first().waitFor({ timeout: 60_000 });
      expect(await box.locator(".nearCountryNote").first().textContent()).toContain("日本の東 12 km");
      expect(await box.locator("li.nearLine").count()).toBe(0);
      expect(await box.locator(".alertCount").textContent()).not.toContain("近傍");
    } finally {
      await page.unroute(lines);
    }
  });

  it("撮像依頼（簡易）: 共有の関心地域で範囲を決め、名前・期間で保存。MIKAGE が撮像依頼の表に書く", async () => {
    const layers = [0, 1, 2, 3, 4, 5].map((n) => `Requests/FeatureServer/${n}`);
    const last = await Promise.all(layers.map(lastId));
    undo.push(() => Promise.all(layers.map((l, i) => edit(l, "deleteFeatures", { where: `OBJECTID>${last[i]}` }))));
    const area = (await rows("Alerts/FeatureServer/3", "ACTIVE=1")).find((x) => x.NAMED_AREA_ID)!;
    expect(area).toBeTruthy();
    await addInput("request");
    const box = await panelOf("request");
    await box.locator("select[aria-label=範囲の決め方]").selectOption("area");
    await box.locator("input[aria-label=共有の関心地域]").fill(`${area.NAME}（${area.NAMED_AREA_ID}）`);
    await box.locator("input[aria-label=依頼の名前]").fill("e2e の依頼");
    await box.locator("input[aria-label=期間の終わり]").fill("2027-01-31");
    const save = box.locator(".saveRequest");
    await expect.poll(() => save.isEnabled(), { timeout: 30_000 }).toBe(true);
    await save.click();
    await expect.poll(async () => (await rows("Requests/FeatureServer/0", "REQ_NAME='e2e の依頼'")).length, { timeout: 30_000 }).toBe(1);
    const [saved] = await rows("Requests/FeatureServer/0", "REQ_NAME='e2e の依頼'");
    expect(new Date(Number(saved.END_AT)).toISOString().slice(0, 10)).toMatch(/^2027-01-3[01]$/);
    await expect.poll(() => box.locator(".requestSaid").textContent(), { timeout: 30_000 }).toContain("「e2e の依頼」");
    expect(await box.locator("input[aria-label=依頼の名前]").inputValue()).toBe("");
  });

  it("衛星の障害情報: 新規で登録 → 復旧 → 削除。MIKAGE が障害情報の表に書く", async () => {
    undo.push(() => edit("Satellites/FeatureServer/3", "deleteFeatures", { where: "OUTAGE_REASON='e2e の障害'" }));
    await addInput("outage");
    const box = await panelOf("outage");
    await box.locator(".addOutage").click();
    const sat = box.locator("select[aria-label=衛星]");
    await sat.locator("option").nth(1).waitFor({ state: "attached", timeout: 30_000 });
    const name = (await sat.locator("option").nth(1).getAttribute("value"))!;
    await sat.selectOption(name);
    await box.locator("input[aria-label=理由]").fill("e2e の障害");
    await box.locator("label.check", { hasText: "撮像停止" }).click();
    // 小数を 1 文字ずつ打っても、そのとおり。読めない値は保存できず、わけが出る
    const angle = box.locator("input[aria-label=オフナディア角の上限]");
    await angle.pressSequentially("22.5");
    expect(await angle.inputValue()).toBe("22.5");
    const perDay = box.locator("input[aria-label='1 日の撮像回数の上限']");
    await perDay.fill("2.5");
    await box.getByText("1 日の撮像回数の上限は整数で").waitFor({ timeout: 10_000 });
    expect(await box.locator(".saveOutage").isDisabled()).toBe(true);
    await perDay.fill("");
    await box.locator(".saveOutage").click();
    await expect.poll(async () => (await rows("Satellites/FeatureServer/3", "OUTAGE_REASON='e2e の障害'")).map((x) => [x.SAT_NAME, x.STOP_IMAGING, x.LIMIT_OFF_NADIR, x.RECOVERED_AT ?? null]), { timeout: 30_000 })
      .toEqual([[name, 1, 22.5, null]]);
    const item = box.locator("li[data-outage]", { hasText: "e2e の障害" });
    await item.waitFor({ timeout: 30_000 });
    expect(await item.locator(".outageStatus").textContent()).toBe("発生中");
    // 開いている間にほかの人が別の項目を直しても、保存で前の値に戻さない
    await item.getByRole("checkbox").click();
    await box.getByRole("button", { name: "編集" }).click();
    await box.locator("input[aria-label=メモ]").fill("書き足した");
    const [now] = await rows("Satellites/FeatureServer/3", "OUTAGE_REASON='e2e の障害'");
    await edit("Satellites/FeatureServer/3", "updateFeatures", { features: JSON.stringify([{ attributes: { OBJECTID: now.OBJECTID, LIMIT_OFF_NADIR: 30, START_TIME: Number(now.START_TIME) - 300_000 } }]) });
    await box.locator(".saveOutage").click();
    await expect.poll(async () => (await rows("Satellites/FeatureServer/3", "OUTAGE_REASON='e2e の障害'")).map((x) => [x.LIMIT_OFF_NADIR, x.START_TIME, x.NOTE]), { timeout: 30_000 })
      .toEqual([[30, Number(now.START_TIME) - 300_000, "書き足した"]]);
    // 一覧を読み直している間に外したチェックを、読み終わったときに戻さない（違う障害を復旧・削除してしまう）
    const tick = item.getByRole("checkbox");
    await page.route("**/mikage/input/outage/list*", async (r) => { await new Promise((ok) => setTimeout(ok, 700)); await r.continue(); });
    await expect.poll(() => box.getByRole("button", { name: "最新を取得" }).isEnabled()).toBe(true);
    const read = page.waitForResponse("**/mikage/input/outage/list*");
    await box.getByRole("button", { name: "最新を取得" }).click();
    expect(await tick.isChecked()).toBe(true);
    await tick.click();
    await read;
    await expect.poll(() => box.getByRole("button", { name: "最新を取得" }).isEnabled()).toBe(true);
    expect(await tick.isChecked()).toBe(false);
    await page.unroute("**/mikage/input/outage/list*");
    await tick.click();
    await box.locator(".recoverOutage").click();
    await expect.poll(async () => (await rows("Satellites/FeatureServer/3", "OUTAGE_REASON='e2e の障害'")).map((x) => Boolean(x.RECOVERED_AT)), { timeout: 30_000 })
      .toEqual([true]);
    // 復旧した障害は既定の一覧から外れる。「復旧済みも表示」で見て、削除
    await expect.poll(() => item.count(), { timeout: 30_000 }).toBe(0);
    await box.locator("label.check", { hasText: "復旧済みも表示" }).click();
    await item.waitFor({ timeout: 30_000 });
    expect(await item.locator(".outageStatus").textContent()).toBe("復旧済み");
    await item.getByRole("checkbox").click();
    await box.getByRole("button", { name: "削除…" }).click();
    // 選び直したら、削除の確認は初めから
    await box.locator(".deleteOutage").waitFor();
    await item.getByRole("checkbox").click();
    expect(await box.locator(".deleteOutage").count()).toBe(0);
    await item.getByRole("checkbox").click();
    await box.getByRole("button", { name: "削除…" }).click();
    await box.locator(".deleteOutage").click();
    await expect.poll(async () => (await rows("Satellites/FeatureServer/3", "OUTAGE_REASON='e2e の障害'")).length, { timeout: 30_000 }).toBe(0);
    expect(asked).toEqual(expect.arrayContaining(["outage/save", "outage/recover", "outage/delete"]));
  });

  it("大画面: 3 段目の部品も表示だけ（書き込みのボタンが押せない・出ない）", async () => {
    await page.click("button:has-text('設定…')");
    await page.locator("select[aria-label=使い方]").selectOption("wall");
    await page.click("[role=dialog] button:has-text('反映')");
    expect((await layout()).use).toBe("wall");
    expect(await (await panelOf("obs_edit")).locator(".saveObsEdit").isDisabled()).toBe(true);
    expect(await (await panelOf("alert")).locator(".sendAlert").isDisabled()).toBe(true);
    expect(await (await panelOf("request")).locator(".saveRequest").isDisabled()).toBe(true);
    expect(await (await panelOf("outage")).locator(".addOutage").count()).toBe(0);
  });

  it("このページは ArcGIS へ書かない（書くのは MIKAGE）・画面の誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
