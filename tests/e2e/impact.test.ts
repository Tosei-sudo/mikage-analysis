// 影響範囲（2026-12-23 tsudo「2 つとも作る」）: 列を選ぶと影響を受けるダッシュボードが出る・ほかの人の「自分だけ」は件数だけ・
// 今すでに動かないもの・CSV・作成者へコメント。作った人（suzuki）と調べる人（root）の 2 つの MIKAGE で確かめ、作ったものは最後に消す。
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const servers: ChildProcess[] = [];
const errors: string[] = [];
const writes: string[] = [];
let browser: Browser;
/** 調べる人・作った人の画面。 */
let page: Page;
let maker: Page;

function start(user: string): Promise<string> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, USERNAME: user } });
  servers.push(server);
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

/** その人のページから MIKAGE の窓口に頼む（窓口は、そのページからの要求だけを受ける）。 */
async function ask<T>(from: Page, path: string, body?: unknown): Promise<T> {
  const [ok, text] = await from.evaluate(async ([to, data]) => {
    const res = await fetch(`mikage/dashboards/${to}`, data === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    return [res.ok, await res.text()] as const;
  }, [path, body] as const);
  if (!ok) throw new Error(`${path}: ${text}`);
  return JSON.parse(text) as T;
}
const HEAD = "影響の試し";
const board = (title: string, layout: object, shared = true) => ({ title: `${HEAD} ${title}`, shared, layout: { format: "mikage-dashboard", version: 1, ...layout } });
const panel = (id: string, title: string, text: string, more = {}) => ({ id, kind: "number", title, x: 0, y: 0, w: 4, h: 3, lang: "sql", text, ...more });
const history = { data: [{ name: "依頼", lang: "sql", text: "SELECT RUN_ID, CAPTURED FROM TBL_REQUEST_HISTORY", key: "RUN_ID" }], panels: [panel("a", "件数", "SELECT COUNT(*) AS n FROM 依頼", { data: "依頼" }), panel("b", "撮像済み", "SELECT SUM(CAPTURED = 1) AS n FROM 依頼", { data: "依頼" })] };

/** 表の行（自分の作ったものだけ。ほかの e2e の残りは見ない）。 */
const rows = () => page.$$eval(".impactTable tbody tr", (list, head) => list.map((r) => [...r.querySelectorAll("td")].map((c) => (c as HTMLElement).innerText.trim().replace(/\s+/g, " "))).filter((c) => c[0].startsWith(head) || c[0].startsWith("自分だけの")), HEAD);
const idle = () => page.waitForFunction(() => !document.querySelector(".impactBusy") && document.querySelector(".impactSummary"), null, { timeout: 60_000 });

beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  maker = await browser.newPage();
  await Promise.all([start("root").then((url) => page.goto(url)), start("suzuki").then((url) => maker.goto(url))]);
  await ask(maker, "save", board("撮像率", history));
  await ask(maker, "save", board("下書き", history, false));
  await ask(maker, "save", board("履歴の一覧", { panels: [panel("t", "履歴", "SELECT * FROM TBL_REQUEST_HISTORY", { kind: "table" })] }));
  await ask(maker, "save", board("古い", { panels: [panel("o", "記録の数", "SELECT COUNT(OLD_KIND) AS n FROM TBL_OBSERVATION")] }));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.waitForFunction(() => (window as unknown as { __analysis?: { S: { cfg: unknown } } }).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashImpact");
});
afterAll(async () => {
  const v = await ask<{ items: { id: string; title: string; revision: number; mine: boolean }[] }>(maker, "list").catch(() => ({ items: [] }));
  for (const x of v.items) if (x.mine && x.title.startsWith(HEAD)) await ask(maker, "delete", { id: x.id, revision: x.revision }).catch(() => {});
  await browser?.close();
  for (const s of servers) s.kill();
});

describe("影響範囲", () => {
  it("列を選ぶと、影響を受けるダッシュボードとパネル。ほかの人の「自分だけ」は件数だけ", async () => {
    await page.waitForSelector("[data-broken]", { timeout: 60_000 });
    await page.selectOption("[aria-label=変えるもの]", "TBL_REQUEST_HISTORY");
    await page.waitForSelector("select[aria-label=列]:enabled");
    expect(await page.textContent("select[aria-label=列] option[value=CAPTURED]")).toBe("撮像結果（CAPTURED）");
    await page.selectOption("[aria-label=列]", "CAPTURED");
    await idle();
    const got = await rows();
    expect(got.filter((r) => r[0].startsWith(HEAD))).toEqual([
      [`${HEAD} 撮像率`, "suzuki", "データ「依頼」の SQL", "件数、撮像済み", "2", "データごと止まる"],
      [`${HEAD} 履歴の一覧`, "suzuki", "表をそのまま（SELECT *）", "履歴", "1", "列が消えるだけ"],
    ]);
    expect(got.find((r) => r[1] === "suzuki" && r[0].startsWith("自分だけの"))).toEqual(["自分だけのダッシュボード 1 件", "suzuki", "（中身は出さない）", "", "2", "データごと止まる"]);
    expect(await page.textContent(".impactView")).not.toContain("下書き");
    expect(await page.textContent(".impactElsewhere")).toContain("VW_PLAN_SHOT");
  });

  it("CSV で保存・値や意味を変えるとき", async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.click(".impactSummary button:has-text('CSV で保存')")]);
    const text = readFileSync((await file.path())!, "utf-8");
    expect(text).toContain("ダッシュボード,ID,作成者,使っているところ,影響を受けるパネル,数,どうなるか,理由");
    expect(text).toContain("件数、撮像済み,2,データごと止まる,該当する列なし: CAPTURED");
    await page.selectOption("[aria-label=変え方]", "meaning");
    await page.waitForFunction(() => /に影響(?!。うち)/.test(document.querySelector(".impactSummary")?.textContent ?? ""));
    expect((await rows()).find((r) => r[0] === `${HEAD} 撮像率`)?.slice(2)).toEqual(["データ「依頼」", "撮像済み", "1", "値が変わる"]);
    await page.selectOption("[aria-label=変え方]", "gone");
    await idle();
  });

  it("作成者へコメントで知らせる（自分だけのものにも）。知らせたら印", async () => {
    await page.click("#impactTell");
    await page.waitForSelector(".impactTell");
    expect(await page.inputValue("[aria-label=コメントの文]")).toMatch(/の列「撮像結果（CAPTURED）」を消すか、名前を変える予定です。/);
    for (const x of await page.$$(".impactTell li")) {
      const [text, on] = [await x.innerText(), (await x.$("[role=checkbox][data-state=checked]")) !== null];
      if (on !== (text.includes(`${HEAD} 撮像率`) || /自分だけのダッシュボード\s*suzuki/.test(text))) await (await x.$("[role=checkbox]"))!.click();
    }
    await page.click("[role=dialog] button:has-text('2 件に知らせる')");
    await page.waitForSelector(".impactTell", { state: "detached" });
    expect((await rows()).find((r) => r[0].startsWith(`${HEAD} 撮像率`))?.[0]).toContain("知らせ済み");
    const { items } = await ask<{ items: { id: string; title: string }[] }>(maker, "list");
    for (const title of ["撮像率", "下書き"]) {
      const id = items.find((x) => x.title === `${HEAD} ${title}`)!.id;
      const talk = await ask<{ items: { body: string; author: string }[] }>(maker, `comments?id=${id}`);
      expect(talk.items.map((c) => c.author)).toEqual(["root"]);
      expect(talk.items[0].body).toContain("影響を受けるところ\n・データ「依頼」の SQL: データごと止まる（件数、撮像済み）");
    }
  });

  it("今すでに動かないものと、開いて戻る", async () => {
    await page.click("[role=tab]:has-text('今すでに動かないもの')");
    await page.waitForSelector(".impactTable");
    expect((await rows()).filter((r) => r[0].startsWith(HEAD))).toEqual([[`${HEAD} 古い`, "suzuki", "パネルの SQL 該当する列なし: OLD_KIND", "記録の数", "1", "エラーになる"]]);
    await page.click(`.impactTable button:has-text("${HEAD} 古い")`);
    await page.waitForSelector("[data-panel=o]");
    await page.click("button[aria-label*='一覧'], button:has-text('一覧')");
    await page.waitForSelector(".impactView");
    await page.click(".impactView button:has-text('一覧')");
    await page.waitForSelector("#dashNew");
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});
