// チュートリアル: コースを「実演」で最後まで通す（赤い枠の所と「タスク完了」の判定が、今の画面と合っているか）、手で操作する、
// 戻る・とばす・続きから。練習のコースは MIKAGE に何も書かず、コース 5 の保存だけが本物。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { chartReady, clickMark, markPoint } from "./chart";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
const errors: string[] = [];
/** ダッシュボードの窓口への、読むだけでない要求。 */
const writes: string[] = [];

type Step = { title: string; todo: string[]; why: string[]; learned?: string[]; points?: string[]; hint?: string; own?: boolean; board?: unknown; next?: unknown; done?: () => boolean; apply?: () => void };
type Course = { id: string; no: number; practice: boolean; why?: () => string; steps: Step[] };
type Tutorial = { pace: { move: number; press: number }; now: { value: { at: number } | null }; reached: { value: boolean }; start(c: Course, at?: number): Promise<void>; stepNow(): Step | null };
type Win = { __analysis: { S: { cfg: unknown }; tutorial: Tutorial; courses: Course[]; dash: Record<string, { value: unknown }> } };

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

/** ダッシュボードの画面を開き、コースの部品を読む。 */
async function ready(): Promise<void> {
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashTutorial");
  await page.waitForSelector("[data-course]");
  await page.evaluate(() => { Object.assign((window as unknown as Win).__analysis.tutorial.pace, { move: 40, press: 40 }); });
}

const begin = async (id: string, at = 0) => {
  await page.evaluate(([c, n]) => {
    const a = (window as unknown as Win).__analysis;
    return a.tutorial.start(a.courses.find((x) => x.id === c)!, n as number);
  }, [id, at] as const);
  await page.waitForSelector("#guideTitle");
};
const at = () => page.textContent("#guideAt");
const pane = (name: string) => page.locator(".guidePane").getByRole("button", { name, exact: true });
const done = () => page.waitForSelector("#guideDone", { timeout: 20_000 });
const label = (name: string) => page.locator(`[data-slot=dialog-content] [aria-label="${name}"]`);
const addPanel = async (kind: string) => {
  await page.click("#dashAddPanel");
  await page.getByRole("menuitem", { name: kind, exact: true }).click();
  await page.waitForSelector("#panelApply");
};

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 860 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => { if (r.url().includes("/mikage/dashboards/") && r.method() !== "GET") writes.push(r.url()); });
  await page.goto(url);
  await ready();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("チュートリアル", () => {
  it("手順の形: 番号の順。操作する手順には、押す所・できたかの判定・分かったこと。言葉は書き言葉", async () => {
    const courses = await page.evaluate(() => (window as unknown as Win).__analysis.courses.map((c) => ({
      id: c.id, no: c.no, practice: c.practice,
      steps: c.steps.map((s) => ({ next: Boolean(s.next), done: Boolean(s.done), board: Boolean(s.board), points: s.points?.length ?? 0, counts: [s.todo.length, s.why.length, s.done ? s.learned?.length ?? 0 : 1], words: [s.title, ...s.todo, ...s.why, ...(s.learned ?? []), ...(s.points ?? []), s.hint ?? ""].join("\n") })),
    })));
    expect(courses.map((c) => c.steps.length)).toEqual([12, 9, 8, 8, 8]);
    expect(courses.map((c) => c.no)).toEqual(courses.map((_, i) => i + 1));
    for (const c of courses) {
      if (c.practice) expect(c.steps[0].board, c.id).toBe(true);
      expect(c.steps[c.steps.length - 1].points, c.id).toBeGreaterThan(0);
      for (const [i, s] of c.steps.entries()) {
        expect(s.done, `${c.id} ${i + 1}`).toBe(s.next);
        expect(Math.min(...s.counts), `${c.id} ${i + 1}`).toBeGreaterThan(0);
        // 2026-12-26 tsudo: 「タスク完了」・「様子」（書き言葉・漢字で）
        expect(s.words, `${c.id} ${i + 1}`).not.toMatch(/できました|ようす|いちばん/);
      }
    }
  });

  /** 今のダッシュボードの中身（パネルの ID は作るたびに変わるので除く。「設定…」が残す空の値も、ないのと同じ）。 */
  const board = () => page.evaluate(() => {
    const { panels, ...rest } = (window as unknown as Win).__analysis.dash.layout.value as { panels: { id: string }[] };
    return JSON.stringify({ ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== "")), panels: panels.map(({ id: _id, ...p }) => p) }, null, 1);
  });

  /** コースを「実演」で最後まで通す（自分で押すだけの手順は「保存」を押す）。戻り値は、手順ごとの、始めたときの中身。 */
  const walk = async (id: string): Promise<string[]> => {
    const boards: string[] = [];
    const steps = await page.evaluate((c) => (window as unknown as Win).__analysis.courses.find((x) => x.id === c)!.steps.map((s) => ({ acts: Boolean(s.next), hint: Boolean(s.hint), own: Boolean(s.own) })), id);
    await page.locator(`[data-course=${id}] button`, { hasText: "開始" }).click();
    for (const [i, s] of steps.entries()) {
      await expect.poll(at).toBe(`手順 ${i + 1} / ${steps.length}`);
      boards.push(await board());
      if (s.acts) {
        // 腕試しは、ヒントを押すまで枠を出さない
        if (s.hint) {
          await page.waitForTimeout(300);
          expect(await page.locator("#guideSpot").count(), `${id} ${i + 1}`).toBe(0);
        } else await page.waitForSelector("#guideSpot", { timeout: 10_000 });
        if (s.own) {
          expect(await pane("実演").count() + await page.locator("#guideSkip").count(), `${id} ${i + 1}`).toBe(0);
          await page.click("#dashSave");
        } else await pane("実演").click();
        await done().catch(async () => { throw new Error(`${id} の手順 ${i + 1} が実演で終わらない: ${await page.locator("#guideTitle").textContent()}`); });
      }
      await page.click("#guideNext");
    }
    await page.waitForSelector(`[data-course=${id}] [aria-label=済み]`);
    expect(await page.locator(".guidePane, .practiceBand, #guideSpot").count()).toBe(0);
    return boards;
  };

  it("練習のコースは、どれも実演で最後まで進む。MIKAGE には書かない", async () => {
    const ids = await page.evaluate(() => (window as unknown as Win).__analysis.courses.filter((c) => c.practice).map((c) => c.id));
    expect(ids).toEqual(["first", "narrow", "check", "show"]);
    const made: Record<string, string[]> = {};
    for (const id of ids) made[id] = await walk(id);
    // ブラウザに残るのは、手順の番号と「済み」だけ
    const kept = JSON.stringify(Object.fromEntries(ids.map((id) => [id, { at: 0, done: true }])));
    expect(await page.evaluate(() => localStorage.getItem("mikage.analysis.tutorial"))).toBe(kept);
    // 途中から始めた（とばす・戻る・続きから）画面は、操作して進んだ画面と同じ中身
    for (const id of ids) {
      for (const [i, want] of made[id].entries()) {
        await begin(id, i);
        expect.soft(await board(), `${id} ${i + 1}`).toBe(want);
      }
    }
    await page.evaluate((v) => localStorage.setItem("mikage.analysis.tutorial", v), kept);
    await page.reload();
    await ready();
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  }, 180_000);

  it("コース 5 は本物の観測記録で作り、本当に保存する（自分のみ）", async () => {
    await walk("own");
    expect(writes.length).toBeGreaterThan(0);
    // 窓を閉じると、保存したダッシュボードが残っている
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => { const it = (window as unknown as Win).__analysis.dash.item.value as { id: string; title: string; shared: boolean }; return [Boolean(it.id), it.title, it.shared]; })).toEqual([true, "観測の件数（練習）", false]);
    // 続きから: 最後の手順は、保存したものを開く。途中の手順は、画面が残っていなければ、作るところから
    await page.click(".dashBar [aria-label=一覧に戻る]");
    await page.waitForSelector("#dashNew");
    await begin("own", 7);
    await page.waitForSelector(".dashBar >> text=観測の件数（練習）");
    await page.waitForSelector("#guideSpot");
    expect(await at()).toBe("手順 8 / 8");
    await page.locator(".guidePane").getByRole("button", { name: "チュートリアルを中断" }).click();
    // ほかの作りかけがないところから、途中の手順
    await page.click(".dashBar [aria-label=一覧に戻る]");
    await page.waitForSelector("#dashNew");
    await begin("own", 4);
    expect(await at()).toBe("手順 2 / 8");
    await page.locator(".guidePane").getByRole("button", { name: "チュートリアルを中断" }).click();
    // 片付け: ほかのテストの一覧に残さない
    await page.click(".dashItem:has-text('観測の件数（練習）')");
    await page.click("#dashEdit");
    await page.click("#dashMore");
    await page.click("[role=menuitem]:has-text('削除…')");
    await page.click("dialog button:has-text('削除')");
    await page.waitForSelector("#dashNew");
    expect(errors).toEqual([]);
    writes.length = 0;
  }, 120_000);

  it("作り直した画面（とばす・戻る・続きから）でも、その手順は完了になる", async () => {
    const left = await page.evaluate(async () => {
      const a = (window as unknown as Win).__analysis;
      const out: string[] = [];
      for (const c of a.courses.filter((x) => x.practice)) {
        for (const [i, s] of c.steps.entries()) {
          if (!s.done || !s.apply) continue;
          await a.tutorial.start(c, i);
          const read = () => Object.values(a.dash.dataResults.value as Record<string, { state: string }>).every((x) => x.state === "done");
          for (let n = 0; n < 50 && !read(); n++) await new Promise((r) => setTimeout(r, 50));
          s.apply();
          for (let n = 0; n < 50 && !s.done(); n++) await new Promise((r) => setTimeout(r, 100));
          if (!s.done()) out.push(`${c.id} ${i + 1} ${s.title}`);
        }
      }
      return out;
    });
    expect(left).toEqual([]);
  }, 120_000);

  it("手で操作しても進む（窓を開いたまま右の欄を押しても、窓は閉じない）", async () => {
    await begin("first", 2);
    await addPanel("数値");
    await page.click("#panelApply");
    await done();
    await page.click("#guideNext");
    await addPanel("グラフ");
    await done();
    // 窓の外の右の欄: 押せて、窓も残る。窓は右の欄に重ならない
    await page.click("#guideNext");
    expect(await at()).toBe("手順 5 / 12");
    const [dialog, guide] = [(await page.locator("[data-slot=dialog-content]").boundingBox())!, (await page.locator(".guidePane").boundingBox())!];
    expect(dialog.x + dialog.width).toBeLessThan(guide.x);
    // 項目を間違えると、直し方が出る
    await label("項目の列").selectOption("活動");
    await page.click("#panelApply");
    await page.waitForSelector("#guideWrong");
    expect(await page.textContent("#guideWrong")).toContain("項目が「活動」のグラフができた");
    await pane("実演").click(); // 間違えたグラフを直す
    await done();
    expect(await page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as { panels: unknown[] }).panels.length)).toBe(2);
    await page.click("#guideNext");
    // 棒を押して答える: 違う棒には助け
    const ports = "section[data-kind=chart]";
    await chartReady(page, ports);
    await clickMark(page, ports, "v0", 1);
    await page.waitForSelector("#guideWrong");
    expect(await page.textContent("#guideWrong")).toBe("東港は 132 件。もっと長い棒がある");
    await clickMark(page, ports, "v0", 0);
    await done();
    await page.click("#guideNext");
    await addPanel("グラフ");
    await label("項目の列").selectOption("撮像日時");
    await label("まとめ方").selectOption("day");
    await page.click("#panelApply");
    await done();
    await page.click("#guideNext");
    // 折れ線をなぞる: 増える前から選ぶと助け、増え始めた所からで完了
    const days = `${ports} >> nth=1`;
    await page.locator(days).scrollIntoViewIfNeeded();
    const id = await page.locator(days).getAttribute("data-panel");
    const line = `section[data-panel="${id}"]`;
    // 点の位置は先に読む（選んだあとは、ポインターの下の点の動きが続く）
    const [early, rise, b] = [await markPoint(page, line, "v0", 10), await markPoint(page, line, "v0", 44), await markPoint(page, line, "v0", 55)];
    const sweep = async (a: { x: number; y: number }) => {
      await page.mouse.move(a.x - 3, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x - 20, b.y, { steps: 4 });
      await page.mouse.move(b.x, b.y);
      await page.mouse.up();
    };
    await sweep(early);
    await page.waitForSelector("#guideWrong");
    expect(await page.textContent("#guideWrong")).toContain("もう少し右から");
    await sweep(rise);
    await done();
    await page.click("#guideNext");
    // 腕試しはとばして、右の端をつかんで広げる
    await page.click("#guideSkip");
    expect(await page.textContent("#guideTitle")).toBe("見やすく並べる");
    await page.waitForSelector("#guideSpot");
    await page.waitForTimeout(400);
    const spot = (await page.locator("#guideSpot").boundingBox())!;
    const grid = (await page.locator(".dashGrid").boundingBox())!;
    await page.mouse.move(spot.x + spot.width / 2, spot.y + spot.height / 2);
    await page.mouse.down();
    await page.mouse.move(grid.x + grid.width - 2, spot.y + spot.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.click("#dashArrange");
    await page.getByRole("menuitem", { name: "高さをそろえる（段ごとに最も高いパネルに合わせる）" }).click();
    await done();
  }, 120_000);

  it("手で操作しても進む: 元の記録・表の行・題をつかんで左上へ", async () => {
    await begin("check", 3);
    await expect.poll(() => page.locator(".selChip").allTextContents()).toEqual(["港 = 南港", "船の種類 = タンカー"]);
    await page.locator("section[data-kind=chart]", { hasText: "船の種類ごとの件数" }).getByRole("button", { name: /の操作$/ }).click();
    await page.getByRole("menuitem", { name: "選択した項目の元の記録を表示" }).click();
    await done();
    expect(await page.textContent("[data-slot=dialog-content]")).toContain("46 件");
    await page.click("#guideNext"); // 窓は閉じる
    await page.waitForSelector("[data-slot=dialog-content]", { state: "detached" });
    await addPanel("表");
    await page.click("#panelApply");
    await done();
    await page.click("#guideNext");
    await page.locator("section[data-kind=table] tbody tr").nth(2).click();
    await done();
    await begin("show", 5);
    const head = (await page.locator("section[data-kind=number] header").boundingBox())!;
    const grid = (await page.locator(".dashGrid").boundingBox())!;
    await page.mouse.move(head.x + 40, head.y + 12);
    await page.mouse.down();
    await page.mouse.move(grid.x + 60, grid.y + 40, { steps: 8 });
    await page.mouse.move(grid.x + 42, grid.y + 14, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => page.locator("#guideSpot").textContent()).toBe("2");
    await page.click("#dashArrange");
    await page.getByRole("menuitem", { name: "幅をそろえる（段ごとに等分）" }).click();
    await done();
  }, 60_000);

  it("中断すると一覧に戻り、読み込み直しても続きから。戻るは前の手順のはじめから", async () => {
    await begin("narrow", 3);
    expect(await page.locator(".practiceBand").count()).toBe(1);
    await page.locator(".guidePane").getByRole("button", { name: "チュートリアルを中断" }).click();
    await page.waitForSelector("#dashNew");
    expect(await page.locator(".guidePane, .practiceBand").count()).toBe(0);
    await page.reload();
    await ready();
    expect(await page.locator("[data-course=narrow]").textContent()).toContain("手順 3 まで");
    await page.locator("[data-course=narrow] button", { hasText: "続きから" }).click();
    await expect.poll(at).toBe("手順 4 / 9");
    await pane("戻る").click();
    await expect.poll(at).toBe("手順 3 / 9");
    // 手順 3 は、中央港を選んだところから
    await expect.poll(() => page.locator(".selChip").allTextContents()).toEqual(["港 = 中央港"]);
    await page.locator(".dashLink").getByRole("button", { name: "すべて解除" }).click();
    await done();
    // ダッシュボードの「一覧」で戻っても、案内は終わる
    await page.click(".dashBar [aria-label=一覧に戻る]");
    await expect.poll(() => page.locator(".guidePane").count()).toBe(0);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  }, 60_000);
});
