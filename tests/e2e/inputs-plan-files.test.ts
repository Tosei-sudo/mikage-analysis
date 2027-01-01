// 入力の部品「撮像計画ファイル出力」（2026-12-19）を、MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から
// 開いたダッシュボードで。明日の計算、カードのドラッグで順番・見送り・採用、初期化、システムを選んで書き出し（確認・前回の置き換え）、
// フォルダを開く。書くのは MIKAGE（の窓口）: ファイルは --export-folder のフォルダへ、出力履歴・撮像の範囲は模擬サーバーへ。
// 部品が模擬サーバーに書いたものは終わりに消す（ほかのテストの数を変えない）。
// 模擬サーバーには Web ツール「日次の計算」があり、設定ファイルの dailyService が use: server（2026-12-20）: 計算と手の変更は
// ページが材料を読んでツールに頼み、書き出しは MIKAGE に手の変更と計画の印を添えて頼む（MIKAGE が読み直し、同じ計画なら書く）。
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const MOCK_PORT = Number(process.env.MOCK_PORT || 8790);
const REST = `http://127.0.0.1:${MOCK_PORT}/arcgis/rest/services`;
const REQUESTS = `${REST}/Requests/FeatureServer/0`;
const HISTORY = `${REST}/Requests/FeatureServer/1`;
const SHOTS = `${REST}/Requests/FeatureServer/3`;
const OUT = mkdtempSync(join(tmpdir(), "mikage-plan-files-e2e-"));
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
const writes: string[] = [];
/** ページが Web ツールに送ったもの（「POST …/GPServer/…」）。 */
const tool: string[] = [];

function start(): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), "--export-folder", OUT], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Win = { __analysis: { S: { cfg: unknown } } };
type Feature = { attributes: Record<string, string | number | null> };

async function oids(layer: string): Promise<number[]> {
  const q = new URLSearchParams({ where: "1=1", outFields: "OBJECTID", returnGeometry: "false", f: "json" });
  const r = await fetch(`${layer}/query?${q}`);
  return ((await r.json()) as { features: Feature[] }).features.map((f) => Number(f.attributes.OBJECTID));
}

async function rows(layer: string, where: string): Promise<Feature[]> {
  const q = new URLSearchParams({ where, outFields: "*", returnGeometry: "false", f: "json" });
  const r = await fetch(`${layer}/query?${q}`);
  return ((await r.json()) as { features: Feature[] }).features;
}

/** 模擬サーバーから消す（後片付けだけ。ページは書かない）。 */
async function remove(layer: string, ids: number[]): Promise<void> {
  if (!ids.length) return;
  const r = await fetch(`${layer}/applyEdits`, { method: "POST", body: new URLSearchParams({ f: "json", deletes: ids.join(",") }) });
  expect(r.ok).toBe(true);
}

/** 依頼の状態を変える（テストの準備と後片付け。ページは書かない）。 */
async function setStatus(objectId: number, status: string): Promise<void> {
  const updates = JSON.stringify([{ attributes: { OBJECTID: objectId, STATUS: status } }]);
  const r = await fetch(`${REQUESTS}/applyEdits`, { method: "POST", body: new URLSearchParams({ f: "json", updates }) });
  expect(r.ok).toBe(true);
}

/** 書き出したファイル（フォルダの下すべて）。 */
function filesIn(dir: string): string[] {
  return readdirSync(dir).flatMap((x) => {
    const p = join(dir, x);
    return statSync(p).isDirectory() ? filesIn(p) : [p];
  });
}

async function addPart(id: string) {
  await page.click("#dashAddPanel");
  await page.click(`#addInput-${id}`);
  const part = page.locator(`.inputPart[data-part=${id}]`);
  await part.waitFor({ timeout: 60_000 });
  return part;
}

const said = (text: string) => page.waitForSelector(`text=${text}`, { timeout: 30_000 });

/** カードをマウスでドラッグして、落とす先の要素の上（top）・下（bottom）・真ん中へ。 */
async function dragTo(part: Locator, card: Locator, to: Locator, where: "top" | "middle" | "bottom" = "middle"): Promise<void> {
  await part.locator("button.planAgain:not([disabled])").waitFor();
  await card.scrollIntoViewIfNeeded();
  const a = (await card.boundingBox())!;
  const b = (await to.boundingBox())!;
  // 枠の上が画面の外（上の帯の下）なら、見えている所へ
  const y = where === "top" ? b.y + 4 : where === "bottom" ? b.y + b.height - 4 : Math.min(Math.max(b.y, 120) + 40, b.y + b.height - 4);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 3 });
  await page.mouse.move(b.x + b.width / 2, y, { steps: 10 });
  await page.mouse.up();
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
    if (/\/GPServer\//.test(r.url())) tool.push(`${r.method()} ${r.url().split("?")[0].replace(/^.*\/GPServer\//, "")}`);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
});

afterAll(async () => {
  await browser?.close();
  server?.kill();
  rmSync(OUT, { recursive: true, force: true });
});

describe("撮像計画ファイル出力", () => {
  it("明日を計算し、ドラッグで順番・見送り・採用、初期化、システムを選んで書き出し（前回の置き換えも）、フォルダを開く", async () => {
    const history = new Set(await oids(HISTORY));
    const shots = new Set(await oids(SHOTS));
    try {
      const part = await addPart("plan_files");
      const lane = (k: string) => part.locator(`[data-lane=${k}]`);
      const card = (name: string) => part.locator(`.planCard:has-text('${name}')`).first();
      const order = async () => lane("taken").locator(".planCard").evaluateAll((xs) => xs.map((x) => x.textContent?.match(/^\d+(.+?) /)?.[1] ?? ""));
      await part.locator("text=対象日とシステムを選択して「計算」").waitFor();
      // 明日を計算: モックの依頼 3 件がすべて採用（枠に入る）。撮像の機会があるのは模擬サーバーを立てた日の次の日まで
      // なので、日本時間の 0 時をまたいで流したときは（既定の「明日」が 2 日後になる）、立てた日の次の日を選ぶ
      const day = part.locator("select[aria-label=対象日]");
      expect(await day.locator("option:checked").textContent()).toContain("（明日）");
      await day.selectOption(new Date(Date.parse(inject("day")) + 86400_000).toISOString().slice(0, 10));
      await part.locator("button.planRun").click();
      await lane("taken").locator(".planCard").nth(2).waitFor({ timeout: 60_000 });
      await part.locator(".planText:has-text('採用 3 件')").waitFor();
      expect(await order()).toEqual(["横須賀", "木更津", "浦賀水道"]);
      // Web ツールで計算した（ページが材料を上げて計算させた）
      await part.locator(".planWhere:has-text('サーバーで計算')").waitFor();
      expect(tool.filter((x) => x.endsWith("uploads/upload")).length).toBe(1);
      expect(tool.filter((x) => x.endsWith("DailyPlan/submitJob")).length).toBe(1);

      // 採用の中で上へ: 木更津を横須賀の前に
      await dragTo(part, card("木更津"), card("横須賀"), "top");
      await part.locator(".planCard >> nth=0 >> text=木更津").waitFor();
      expect(await order()).toEqual(["木更津", "横須賀", "浦賀水道"]);
      // 見送りへ（手動で見送り）、また採用の先頭へ（枠を超えても採用）
      await dragTo(part, card("浦賀水道"), lane("held"));
      await lane("held").locator(".planCard:has-text('浦賀水道'):has-text('手動で見送り')").waitFor();
      await part.locator(".planText:has-text('採用 2 件')").waitFor();
      await dragTo(part, card("浦賀水道"), card("木更津"), "top");
      await lane("taken").locator(".planCard:has-text('浦賀水道')").waitFor();
      expect(await order()).toEqual(["浦賀水道", "木更津", "横須賀"]);
      expect(await lane("taken").locator(".planCard:has-text('浦賀水道'):has-text('手動で採用')").count()).toBe(1);
      // 初期化: 手の変更を戻す
      await part.locator("button.planReset").click();
      await part.locator(".planCard >> nth=0 >> text=横須賀").waitFor();
      expect(await order()).toEqual(["横須賀", "木更津", "浦賀水道"]);
      // 手の変更はツールで計算し直した（材料は上げ直さない。最初の計算・ドラッグ 3 回・初期化）
      expect(tool.filter((x) => x.endsWith("uploads/upload")).length).toBe(1);
      expect(tool.filter((x) => x.endsWith("DailyPlan/submitJob")).length).toBe(5);

      // 計算のあとでデータが変わった（浦賀水道を停止に）: 書き出しを頼むと MIKAGE が読み直した計画になり、書かない
      await setStatus(3, "停止");
      try {
        await part.locator("button.planWrite").click();
        await part.locator(".planChanged:has-text('データの変更により計画に変更あり')").waitFor();
        // 浦賀水道の手の変更（見送りへ・採用へ）は当てられずに飛ばした
        await part.locator(".planChanged:has-text('適用できない手動の変更 2 件をスキップ')").waitFor();
        expect(await order()).toEqual(["横須賀", "木更津"]);
        expect(await page.locator(".planConfirm").count()).toBe(0);
      } finally {
        await setStatus(3, "有効");
      }
      // 計算し直す（またツールで）
      await part.locator("button.planAgain").click();
      await lane("taken").locator(".planCard").nth(2).waitFor({ timeout: 60_000 });
      await part.locator(".planWhere:has-text('サーバーで計算')").waitFor();
      expect(await part.locator(".planChanged").count()).toBe(0);
      expect(tool.filter((x) => x.endsWith("uploads/upload")).length).toBe(2);

      // 最適化: ボタンが段階で変わり、差の 1 行が出る。採用の中では並べ替えられず、見送りにすると「最適化し直す」
      const step = part.locator("button.planImprove");
      expect(await step.textContent()).toBe("最適化");
      await step.click();
      await part.locator("button.planImprove:has-text('最適化済み')").waitFor({ timeout: 60_000 });
      expect(await step.isDisabled()).toBe(true);
      await part.locator(".planImproved:has-text('最適化: 採用 3 件のまま')").waitFor();
      const jobs = tool.filter((x) => x.endsWith("DailyPlan/submitJob")).length;
      await dragTo(part, card("木更津"), card("横須賀"), "top");
      expect(await order()).toEqual(["横須賀", "木更津", "浦賀水道"]);
      expect(tool.filter((x) => x.endsWith("DailyPlan/submitJob")).length).toBe(jobs);
      await dragTo(part, card("浦賀水道"), lane("held"));
      await part.locator("button.planImprove:has-text('最適化し直す'):not([disabled])").waitFor();
      await part.locator(".planImproved:has-text('その後に手動の変更あり')").waitFor();
      await part.locator("button.planBack").click();
      await part.locator("button.planImprove", { hasText: /^最適化$/ }).waitFor();
      expect(await part.locator(".planImproved").count()).toBe(0);
      expect(await lane("held").locator(".planCard:has-text('浦賀水道')").count()).toBe(1);
      await part.locator("button.planReset").click();
      await lane("taken").locator(".planCard").nth(2).waitFor();
      // 最適化した案を書き出す（MIKAGE が同じ案を当て直す）
      await step.click();
      await part.locator("button.planImprove:has-text('最適化済み')").waitFor({ timeout: 60_000 });

      // システムを選ぶ（光学）: そのシステムの候補だけ。木更津を見送りにして書き出し
      await part.locator("select[aria-label=システム]").selectOption("MOCK-OPT");
      await part.locator("button.planWrite:has-text('モック光学システム を書き出し')").waitFor();
      expect(await order()).toEqual(["横須賀", "木更津"]);
      await dragTo(part, card("木更津"), lane("held"));
      await lane("held").locator(".planCard:has-text('木更津')").waitFor();
      await part.locator("button.planWrite").click();
      const dialog = page.locator(".planConfirm");
      await dialog.waitFor();
      await dialog.locator("text=モック光学システム").first().waitFor();
      await dialog.locator("button.planGo").click();
      await part.locator(".planResult:has-text('書き出し:')").waitFor({ timeout: 60_000 });
      const files = filesIn(OUT);
      expect(files.length).toBe(1);
      const text = readFileSync(files[0]).toString("latin1"); // cp932: 名前は読まず、ID で
      const ids = (await rows(HISTORY, "1=1")).filter((f) => !history.has(Number(f.attributes.OBJECTID)));
      expect(ids.map((f) => f.attributes.RESULT).sort()).toEqual(["採用", "見送り"]);
      const yoko = ids.find((f) => f.attributes.RESULT === "採用")!.attributes.REQ_ID as string;
      const kisa = ids.find((f) => f.attributes.RESULT === "見送り")!.attributes.REQ_ID as string;
      expect(text).toContain(yoko);
      expect(text).not.toContain(kisa);

      // もう一度書き出す: 前回の出力履歴を置き換える
      await part.locator("button.planWrite").click();
      await dialog.locator("button.planReplace").waitFor();
      await dialog.locator("text=登録済み").first().waitFor();
      await dialog.locator("button.planReplace").click();
      await part.locator(".planResult:has-text('前回の 2 件を置き換え')").waitFor({ timeout: 60_000 });
      expect((await rows(HISTORY, "1=1")).filter((f) => !history.has(Number(f.attributes.OBJECTID))).length).toBe(2);

      // フォルダを開く（MIKAGE なしの窓口は、頼まれた操作を記録して答える）
      await part.locator("button.planOpen").first().click();
      await said("MIKAGE なし: open_folder を記録");
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
      // 上げた材料は計算し直し・MIKAGE の計算に移ったときに消した
      expect(tool.filter((x) => /uploads\/[^/]+\/delete$/.test(x)).length).toBe(2);
    } finally {
      await remove(HISTORY, (await oids(HISTORY)).filter((x) => !history.has(x)));
      await remove(SHOTS, (await oids(SHOTS)).filter((x) => !shots.has(x)));
    }
  });
});
