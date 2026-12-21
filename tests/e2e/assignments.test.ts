// 表示の部品「分担の状況」（A10, 2026-12-20）: 分担の表（模擬サーバーの Work/0。ここで行を足し、終わりに消す）を、人ごと
// （保留が長い人が先）・画像ごとに出し、人・画像を押すとその行を選ぶ。観測記録のデータを足すと、担当にしたあとの記録の数。
// ページは書かない（読むだけ）。
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const WORK = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services/Work/FeatureServer/0`;
const H = 3_600_000;
const SUZUKI = "e2e分担-suzuki";
const SATO = "e2e分担-sato";
// 模擬サーバーの観測記録の記録者（最初の画像に 2 件。作成は撮像のあと）
const MOCK = "モック";
/** 模擬サーバーの画像（ID と撮像日時は動かした日で変わる）: 観測記録のある最初の画像・保留 2 つ・完了。 */
const images = (JSON.parse(readFileSync(join(dirname(inject("config")), "files", "catalog", "images.json"), "utf-8")) as { id: string; acquired: number }[]);
const [SEEN, LONG, SHORT, , FINISHED] = images.map((x) => x.id);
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

/** 模擬サーバーへ直接（行を足す・後片付け。ページは書かない）。 */
async function edit(op: "addFeatures" | "deleteFeatures", form: Record<string, string>): Promise<void> {
  const r = await fetch(`${WORK}/${op}`, { method: "POST", body: new URLSearchParams({ ...form, f: "json" }) });
  if (!r.ok) throw new Error(`Work/0/${op}: ${r.status}`);
}
const MINE = [SUZUKI, SATO, MOCK].map((x) => `'${x}'`).join(",");

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Sel = { panel: string; data: string; dims: string[]; tuples: unknown[][]; label: string };
const selections = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.selections.value as Sel[]);
const box = () => page.locator("section[data-kind=view] [data-part=assignments]");
/** 人の並び（このテストの人だけ）。 */
const people = async () => (await box().locator(".workPerson").evaluateAll((els) => els.map((e) => e.getAttribute("data-who") ?? ""))).filter((x) => [SUZUKI, SATO, MOCK].includes(x));

beforeAll(async () => {
  const now = Date.now();
  const row = (image: string, who: string, status: string, taken: number, updated: number, done: number | null = null) => ({
    attributes: { IMAGE_ID: image, IMAGE_NAME: image, ASSIGNEE: who, STATUS: status, TAKEN_AT: taken, DONE_AT: done, UPDATED_DATE: updated, CREATED_DATE: taken },
  });
  await edit("deleteFeatures", { where: `ASSIGNEE IN (${MINE})` });
  await edit("addFeatures", {
    features: JSON.stringify([
      row(SEEN, MOCK, "作業中", images[0].acquired - H, images[0].acquired - H),
      row(LONG, SUZUKI, "保留", now - 80 * H, now - 60 * H),
      row(SHORT, SATO, "保留", now - 10 * H, now - 3 * H),
      row(SEEN, SATO, "作業中", now - 2 * H, now - 2 * H),
      row(FINISHED, SATO, "完了", now - 50 * H, now - 30 * H, now - 30 * H),
    ]),
  });
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await page.click("#viewDashboard");
  await page.click("#dashNew");
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
  await edit("deleteFeatures", { where: `ASSIGNEE IN (${MINE})` });
});

describe("分担の状況", () => {
  it("パネルを追加 ▸ MIKAGE の表示: 観測記録と基礎情報に「分担の状況」。人ごとに、長い保留のある人が先", async () => {
    await page.click("#dashAddPanel");
    await expect.poll(() => page.locator(".mikageView").allTextContents()).toContain("分担の状況");
    await page.click("#addView-assignments");
    await box().locator(".workPerson").first().waitFor({ timeout: 60_000 });
    await expect.poll(people, { timeout: 30_000 }).toEqual([SUZUKI, SATO, MOCK]);
    const suzuki = box().locator(`.workPerson[data-who="${SUZUKI}"]`);
    expect(await suzuki.innerText()).toContain("作業中 0・保留 1・完了 0");
    expect(await suzuki.locator(".workState").first().getAttribute("data-long")).toBe("1");
    expect(await suzuki.locator(".workState").first().innerText()).toBe("保留 2 日");
    // sato: 保留（3 時間）が先、作業中が後。直近 7 日の完了 1
    const sato = box().locator(`.workPerson[data-who="${SATO}"]`);
    expect(await sato.innerText()).toContain("作業中 1・保留 1・完了 1");
    expect(await sato.locator(".workState").allInnerTexts()).toEqual(["保留 3 時間", "作業中 2 時間"]);
    expect(Number(await box().locator(".workCounts [data-state=long]").innerText().then((t) => t.replace(/\D+/g, " ").trim().split(" ").pop()))).toBeGreaterThanOrEqual(1);
  });

  it("人を押すとその人の分担を選ぶ（もう一度で外す）。画像を押すとその画像", async () => {
    await box().locator(`.workPerson[data-who="${SUZUKI}"] > button`).click();
    await expect.poll(async () => (await selections()).map((s) => s.label)).toEqual([`担当 ${SUZUKI}`]);
    expect((await selections())[0]).toMatchObject({ data: "分担", dims: ["ASSIGNEE"], tuples: [[SUZUKI]] });
    await box().locator(`.workPerson[data-who="${SUZUKI}"] > button`).click();
    await expect.poll(selections).toEqual([]);
    await box().locator(`.workPerson[data-who="${SATO}"] .workImage`).first().click();
    await expect.poll(async () => (await selections())[0]?.tuples).toEqual([[SHORT]]);
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.clearSelection());
  });

  it("画像ごと: 保留が長い画像が先、画像にだれが", async () => {
    await box().getByRole("radio", { name: "画像ごと" }).click();
    const order = await box().locator(".workImageRow").evaluateAll((els) => els.map((e) => e.getAttribute("data-image")));
    expect(order.indexOf(LONG)).toBeLessThan(order.indexOf(SHORT));
    expect(order.indexOf(SHORT)).toBeLessThan(order.indexOf(SEEN));
    // 完了だけの画像は出ない
    expect(order).not.toContain(FINISHED);
    const both = await box().locator(`.workImageRow[data-image="${SEEN}"]`).innerText();
    expect(both).toContain(MOCK);
    expect(both).toContain(SATO);
    await box().getByRole("radio", { name: "人ごと" }).click();
  });

  it("記録の数も出す: 観測記録のデータを足し、担当にしたあとの本人の記録を数える", async () => {
    await box().getByRole("button", { name: "記録の数も出す" }).click();
    const l = await page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as { data: { name: string; text: string }[] });
    expect(l.data.map((d) => d.name)).toContain("観測記録");
    const mock = box().locator(`.workPerson[data-who="${MOCK}"]`);
    await expect.poll(() => mock.locator("> button").innerText(), { timeout: 60_000 }).toContain("記録 2");
    // sato は同じ画像を記録のあとに担当にしたので 0
    expect(await box().locator(`.workPerson[data-who="${SATO}"] > button`).innerText()).toContain("記録 0");
  });

  it("書き込みも誤りもない", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
