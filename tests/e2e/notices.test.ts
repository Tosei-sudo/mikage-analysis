// 表示の部品「通知の流れ」（A15, 2026-12-20）: 通報記録・撮像依頼の承認の記録・建物の変更記録・撮像の範囲（模擬サーバーに
// ここで行を足し、終わりに消す）と画像カタログを、新しい順に 1 本の流れに。「ここまで見た」のあとに来たものに印。
// ページは query だけ（書かない）。ブラウザに残すのは見た時刻だけ。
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
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const ALERTS = "Alerts/FeatureServer/2";
const APPROVALS = "Requests/FeatureServer/5";
const SHOTS = "Requests/FeatureServer/3";
const CHANGES = "Sight/FeatureServer/5";
const MIN = 60_000;
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** 足す前の最後の OBJECTID（後片付けでそれより後を消す）。 */
const last: Record<string, number> = {};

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

/** 模擬サーバーへ直接（行を足す・後片付け。ページは書かない）。 */
async function edit(layer: string, op: "addFeatures" | "deleteFeatures", form: Record<string, string>): Promise<void> {
  const r = await fetch(`${REST}/${layer}/${op}`, { method: "POST", body: new URLSearchParams({ ...form, f: "json" }) });
  if (!r.ok) throw new Error(`${layer}/${op}: ${r.status}`);
}
async function lastId(layer: string): Promise<number> {
  const r = await fetch(`${REST}/${layer}/query?where=1%3D1&returnIdsOnly=true&f=json`);
  return Math.max(0, ...(((await r.json()) as { objectIds?: number[] }).objectIds ?? []));
}
const add = (layer: string, attributes: Record<string, unknown>) => edit(layer, "addFeatures", { features: JSON.stringify([{ attributes }]) });

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
const box = () => page.locator("section[data-kind=view] [data-part=notices]");
const titles = () => box().locator(".noticeItem").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-kind")} ${e.querySelector(".noticeTitle")?.textContent ?? ""}`));

beforeAll(async () => {
  for (const l of [ALERTS, APPROVALS, SHOTS, CHANGES]) last[l] = await lastId(l);
  const now = Date.now();
  await add(ALERTS, { OBS_ID: "e2e-notice", REPORT_NAME: "e2e 定時報", TEXT: "横須賀港 船舶 3 隻\n2 行目", REPORTED_AT: now - 60 * MIN, REPORTED_BY: "sato", MANUAL: 0 });
  await add(APPROVALS, { APPROVAL_ID: "e2e-ap", REQ_ID: "e2e-req", REQ_NAME: "e2e 浦賀水道 夜間", ACTION: "承認", ACTOR: "tanaka", REQUEST_GROUP: "第1班", ACTED_AT: now - 120 * MIN });
  await add(CHANGES, { CHANGE_ID: "e2e-ch", BUILDING_ID: "B-e2e", FIELD_NAME: "状態", OLD_VALUE: "建設中", NEW_VALUE: "完成", CHANGE_SOURCE: "画像", CREATED_DATE: now - 180 * MIN, CREATED_USER: "suzuki" });
  await add(SHOTS, { SHOT_ID: "e2e-shot", RUN_DATE: now - 30 * MIN, SATELLITE: "E2E-SAT", PASS_TIME: now + 360 * MIN, REQ_NAMES: "e2e 横須賀 定点", REQUEST_GROUP: "第1班" });
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  for (const [l, id] of Object.entries(last)) await edit(l, "deleteFeatures", { where: `OBJECTID > ${id}` });
});

describe("通知の流れ", () => {
  it("パネルを追加 ▸ MIKAGE の表示: MIKAGE とのつながりに「通知の流れ」。新しい順に 1 本", async () => {
    await page.click("#dashAddPanel");
    await expect.poll(() => page.locator(".mikageView").allTextContents()).toContain("通知の流れ");
    await page.click("#addView-notices");
    await expect.poll(async () => (await titles()).filter((t) => /e2e/i.test(t)).length, { timeout: 60_000 }).toBe(4);
    const mine = (await titles()).filter((t) => /e2e/i.test(t));
    expect(mine).toEqual([
      expect.stringMatching(/^shot 撮像予定 E2E-SAT \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/),
      "alert e2e 定時報・横須賀港 船舶 3 隻",
      "approval e2e 浦賀水道 夜間: 承認",
      "building 建物 B-e2e の状態: 建設中 → 完成",
    ]);
    // 模擬サーバーの画像（直近 3 日に登録したもの）も
    expect((await titles()).some((t) => t.startsWith("image 新着画像 "))).toBe(true);
    // まだ見ていないので印なし
    expect(await box().locator(".noticeItem[data-new]").count()).toBe(0);
  });

  it("ここまで見た のあとに来たものに印（見た時刻だけをブラウザに残す）", async () => {
    await box().getByRole("button", { name: "ここまで見た" }).click();
    const kept = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith("mikage-analysis:notices-seen:")));
    expect(kept).toHaveLength(1);
    expect(kept[0][1]).toMatch(/^\d{13}$/);
    // 見た時刻は「今」と流れの一番新しい時刻の遅いほう。模擬サーバーの最新の画像の登録時刻（撮像の 3 時間後）は、
    // 時刻によってはまだ先なので、見た時刻のあとに来たものとして足す（UTC 2:36〜4:36 ごろに落ちていた）
    const seenAt = Number(kept[0][1]);
    await add(ALERTS, { OBS_ID: "e2e-notice-2", REPORT_NAME: "e2e 臨時報", TEXT: "浦賀水道 船舶 1 隻", REPORTED_AT: seenAt + 1000, REPORTED_BY: "sato", MANUAL: 1 });
    await box().getByRole("button", { name: "今すぐ確認" }).click();
    await expect.poll(() => box().locator(".noticeItem[data-new]").count(), { timeout: 30_000 }).toBe(1);
    expect(await box().locator(".noticeItem[data-new]").innerText()).toContain("e2e 臨時報・浦賀水道 船舶 1 隻");
    expect(await box().locator(".noticeCounts").innerText()).toContain("新しい 1");
  });

  it("見え方: 出す種類を通報だけに", async () => {
    await page.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const l = d.layout.peek() as { panels: { kind: string; view?: { part: string; opts?: unknown } }[] };
      const p = l.panels.find((x) => x.kind === "view" && x.view?.part === "notices")!;
      d.putPanel({ ...p, view: { ...p.view, opts: { kinds: ["alert"] } } });
    });
    await expect.poll(async () => [...new Set((await titles()).map((t) => t.split(" ")[0]))], { timeout: 30_000 }).toEqual(["alert"]);
  });

  it("書き込みも誤りもない", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
