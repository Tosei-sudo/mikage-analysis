// ダッシュボードの隠し部品「あみだくじ」（2026-12-22）: ルーレットと同じ隠しコマンドで「パネルを追加」に出し、手で書いた参加者・データの列の参加者で引く。
// 始める前の横線の追加、1 人ずつ・全員の結果、引き直す、書き込みなしを見る。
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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown }> } };
const settled = () => page.waitForFunction(() => {
  const r = (window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>;
  return Object.values(r).length > 0 && Object.values(r).every((x) => x.state !== "running") && !document.querySelector(".partWait");
}, null, { timeout: 60_000 });
const amida = () => page.locator("section[data-kind=amida]");
const rungs = async () => Number(await amida().locator(".amidaBody").getAttribute("data-rungs"));
/** 下の札の文字（左から）。 */
const ends = () => amida().locator(".amidaEnd").allTextContents();
const SECRET = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];
const PEOPLE = ["佐藤", "鈴木", "田中", "高橋", "伊藤"];

beforeAll(async () => {
  const url = await start();
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashTemplates");
  await page.click(".dashTemplate[data-template=satellites]");
  await page.waitForSelector("section[data-panel=t1] [role=checkbox][aria-label=OPT-X]", { timeout: 60_000 });
  await settled();
});
afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe("隠し部品「あみだくじ」", () => {
  it("隠しコマンドの前は出ない。↑↑↓↓←→←→BA でルーレットといっしょに出る", async () => {
    await page.click("#dashAddPanel");
    await page.locator("[role=menu]").waitFor();
    expect(await page.locator("#addAmida").count()).toBe(0);
    expect(await page.locator("[role=menu]").textContent()).not.toContain("あみだくじ");
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").waitFor({ state: "detached" });
    await page.locator("#dashTitle").click();
    for (const k of SECRET) await page.keyboard.press(k);
    await page.click("#dashAddPanel");
    await page.locator("#addAmida").waitFor();
    expect(await page.locator("#addRoulette").count()).toBe(1);
  });

  it("手で書く: 2 人からで結果があるときだけ反映できる", async () => {
    await page.click("#addAmida");
    const dialog = page.locator("[role=dialog]");
    await dialog.getByText("パネルの編集（あみだくじ）").waitFor();
    expect(await page.locator("#panelApply").isDisabled()).toBe(true);
    await dialog.locator("input[aria-label=題]").fill("今日の当番");
    await dialog.locator("textarea[aria-label=結果]").fill("当番 *2");
    await dialog.locator("textarea[aria-label=参加者]").fill("佐藤");
    expect(await page.locator("#panelApply").isDisabled()).toBe(true);
    await dialog.locator("textarea[aria-label=参加者]").fill(Array.from({ length: 21 }, (_x, i) => `人${i}`).join("\n"));
    expect(await page.locator("#panelApply").isDisabled()).toBe(true);
    await dialog.locator("textarea[aria-label=参加者]").fill(PEOPLE.join("\n"));
    expect(await dialog.textContent()).toContain("現在 5 人");
    expect(await dialog.textContent()).toContain("残り 3 本は「はずれ」");
    await dialog.locator("select[aria-label=たどる速さ]").selectOption("short");
    await page.click("#panelApply");
    await amida().locator(".amidaName").first().waitFor();
    expect(await amida().locator(".amidaName").allTextContents()).toEqual(PEOPLE);
    // 結果は着くまで分からない（札にも、画面の部品のどこにも書かない）
    expect(await ends()).toEqual(Array(5).fill("？"));
    expect(await amida().innerHTML()).not.toContain("はずれ");
  });

  it("始める前は、線の間を押すと横線が増える", async () => {
    const before = await rungs();
    const area = (await amida().locator(".amidaAdd").boundingBox())!;
    // 1 つ目の間の、いちばん下（横線を引く範囲の外は、範囲の端へ寄せる）
    await page.mouse.click(area.x + area.width / 8, area.y + area.height - 1);
    await expect.poll(rungs).toBe(before + 1);
  });

  it("名前を押すとたどって、その人の結果だけ開く。もう横線は足せない", async () => {
    await amida().locator(".amidaName", { hasText: "鈴木" }).click();
    expect(await amida().locator(".amidaResult").textContent()).toContain("鈴木 をたどり中");
    expect(await amida().locator(".amidaAdd").count()).toBe(0);
    await page.mouse.move(5, 5);
    await amida().locator(".amidaGot").waitFor({ timeout: 10_000 });
    expect(await amida().locator(".amidaWho").textContent()).toBe("鈴木");
    const got = await amida().locator(".amidaGot").textContent();
    expect(["当番", "はずれ"]).toContain(got);
    const now = await ends();
    expect(now.filter((x) => x === "？")).toHaveLength(4);
    expect(now).toContain(got);
    expect(await amida().locator(".amidaTrace").count()).toBe(1);
  });

  it("残りの結果: 全員が別々の札に着き、当番は 2 人。最大化しても同じくじのまま", async () => {
    const one = await ends();
    await amida().locator(".amidaAll").click();
    await amida().locator(".amidaCopy").waitFor({ timeout: 10_000 });
    const all = await ends();
    expect([...all].sort()).toEqual(["はずれ", "はずれ", "はずれ", "当番", "当番"].sort());
    one.forEach((x, i) => { if (x !== "？") expect(all[i]).toBe(x); });
    await page.mouse.move(5, 5);
    const names = await amida().locator(".amidaName").evaluateAll((l) => l.map((x) => x.getAttribute("aria-label")!));
    expect(names.filter((x) => x.endsWith(": 当番"))).toHaveLength(2);
    expect(await amida().locator(".amidaSummary").textContent()).toBe(names.filter((x) => x.endsWith(": 当番")).join("・"));
    // 線の先（折れ線の最後の点）の下に、その人の結果の札がある
    const same = await amida().evaluate((el) => {
      const cards = [...el.querySelectorAll<HTMLElement>(".amidaEnd")].map((c) => ({ x: c.offsetLeft + c.offsetWidth / 2, title: c.title }));
      return [...el.querySelectorAll(".amidaTrace")].map((t) => {
        const x = Number(t.getAttribute("points")!.split(" ").at(-1)!.split(",")[0]);
        return cards.filter((c) => Math.abs(c.x - x) < 2).length;
      });
    });
    expect(same).toEqual([1, 1, 1, 1, 1]);
    await amida().locator("header").dblclick({ position: { x: 60, y: 10 } }).catch(() => undefined);
    expect(await ends()).toEqual(all);
    // ダッシュボードに残すのは決め方だけ
    const kept = await page.evaluate(() => JSON.stringify((window as unknown as Win).__analysis.dash.layout.value));
    expect(kept).toContain("佐藤\\n鈴木");
    expect(kept).not.toContain("rungs");
    expect(kept).not.toContain("opened");
  });

  it("引き直すと、はじめに戻る", async () => {
    await amida().locator(".amidaRedraw").click();
    await expect.poll(ends).toEqual(Array(5).fill("？"));
    expect(await amida().locator(".amidaTrace").count()).toBe(0);
    expect(await amida().locator(".amidaAdd").count()).toBe(1);
  });

  it("データの列から: 参加者は列の値。ほかのパネルで絞り込むと参加者も変わる。動きを減らす設定ではすぐ開く", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await amida().locator("button[aria-label^=パネル]").click();
    await page.getByRole("menuitem", { name: /編集/ }).click();
    const dialog = page.locator("[role=dialog]");
    await dialog.locator("select[aria-label=参加者の指定方法]").selectOption("data");
    await dialog.locator("select[aria-label=データ]").selectOption("衛星");
    await dialog.locator("select[aria-label=参加者の列]").selectOption("衛星");
    await page.click("#panelApply");
    await settled();
    const count = () => amida().locator(".amidaName").count();
    await expect.poll(count, { timeout: 10_000 }).toBeGreaterThan(2);
    const many = await count();
    await amida().locator(".amidaAll").click();
    await amida().locator(".amidaCopy").waitFor({ timeout: 2_000 });
    expect((await ends()).filter((x) => x === "当番")).toHaveLength(2);
    // 名前の札・結果の札は重ならず、枠の中
    const over = await amida().evaluate((el) => {
      const box = el.querySelector(".amidaBody")!.getBoundingClientRect();
      const bad: string[] = [];
      for (const cls of [".amidaName", ".amidaEnd"]) {
        let right = box.left - 1;
        for (const c of el.querySelectorAll(cls)) {
          const b = c.getBoundingClientRect();
          if (b.left < right - 0.5 || b.right > box.right + 0.5) bad.push(c.textContent ?? "");
          right = b.right;
          // 縦書きの文字が消えていない（狭い札で、文字の枠の高さが 0 になったことがある）
          if (c.querySelector("span")!.getBoundingClientRect().height < 10) bad.push(`文字なし: ${c.textContent}`);
        }
      }
      return bad;
    });
    expect(over).toEqual([]);
    // 一覧で 1 機だけ選ぶと、参加者も 1 人に
    await page.locator("section[data-panel=t1] [role=checkbox][aria-label=OPT-X]").click();
    await settled();
    await expect.poll(async () => (await count()) !== many, { timeout: 10_000 }).toBe(true);
  });

  it("エラーなし・ArcGIS へは読むだけ", () => {
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});
