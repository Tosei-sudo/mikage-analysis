// ダッシュボードのコメントと変更履歴（2026-12-23 tsudo「4つとも作る」）: 書くのは MIKAGE（mikage/dashboards/comment…・revision…）。
// 作った人（root）とほかの人（suzuki）の 2 つの MIKAGE で、書く・返信・対応済み・この表示にする・削除、版を見る・戻す・複製、
// 部品「通知の流れ」を確かめる。作ったダッシュボードは最後に消す（模擬サーバーのデータはほかの e2e と共有）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fetchAsPage, notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const servers: ChildProcess[] = [];
const errors: string[] = [];
const writes: string[] = [];
let browser: Browser;
/** 作った人・ほかの人の画面。 */
let mine: Page;
let other: Page;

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

async function openPage(user: string): Promise<Page> {
  const url = await start(user);
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashNew", { timeout: 30_000 });
  return page;
}

type Sig = { value: unknown; peek(): unknown };
type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, Sig & ((...a: unknown[]) => unknown)> } };
const TITLE = "コメントの試し";
let id = "";

const open = (page: Page, which = id) => page.evaluate((x) => (window as unknown as Win).__analysis.dash.open(x), which);
const state = (page: Page) => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const l = d.layout.value as { panels: { title: string }[] };
  return { item: d.item.value as { id: string; title: string; revision: number }, editing: d.editing.value as boolean, panels: l.panels.map((p) => p.title), period: d.period.value as string, values: d.values.value as Record<string, string> };
});
const saved = async (page: Page) => {
  await page.click("#dashSave");
  await page.waitForSelector("#dashEdit", { timeout: 30_000 });
};
/** 確かめる窓のボタン。 */
const sure = (page: Page, label: string) => page.click(`dialog.modal button:has-text("${label}")`);

beforeAll(async () => {
  browser = await chromium.launch();
  [mine, other] = await Promise.all([openPage("root"), openPage("suzuki")]);
  await mine.evaluate((title) => {
    const d = (window as unknown as Win).__analysis.dash;
    const panel = (x: object) => ({ ...(d.blankPanel("number") as object), w: 4, h: 3, ...x });
    d.create([
      panel({ id: "p1", title: "種類の件数", text: "SELECT COUNT(*) AS n FROM TBL_OBSERVATION WHERE (:種類 = '' OR KIND LIKE :種類 || '%')" }),
      panel({ id: "p2", title: "画像の件数", x: 4, text: "SELECT COUNT(*) AS n FROM TBL_IMAGE_CATALOG" }),
    ], [], [], { title, period: "30d" });
  }, TITLE);
  await mine.waitForSelector("#dashSave");
});
afterAll(async () => {
  await mine?.evaluate(async (title) => {
    const send = (body: unknown) => fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string; revision: number; mine: boolean }[] };
    for (const x of v.items) if (x.mine && x.title.startsWith(title)) await send({ id: x.id, revision: x.revision });
  }, TITLE).catch(() => {});
  await browser?.close();
  for (const s of servers) s.kill();
});

describe("コメント", () => {
  it("保存するまでは出さない。保存すると「コメント」「履歴」が出る", async () => {
    expect(await mine.locator("#dashComments, #dashHistory").count()).toBe(0);
    await saved(mine);
    id = (await state(mine)).item.id;
    await mine.waitForSelector("#dashComments");
    await mine.waitForSelector("#dashHistory");
  });

  it("ほかの人がパネルのメニューから書く。今の期間と条件もいっしょに", async () => {
    await open(other);
    await other.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.setPeriod("7d");
      d.setValues({ 種類: "船舶" });
    });
    await other.click("[data-panel=p1] [aria-label*='の操作']");
    await other.click("[role=menuitem]:has-text('コメント…')");
    await other.waitForSelector(".talkPane textarea[aria-label='「種類の件数」にコメント']");
    expect(await other.textContent(".talkPane")).toContain("現在の表示も記録（直近 7 日・船舶）");
    await other.fill(".talkPane textarea", "<30 件に減った。確認してほしい");
    await other.keyboard.press("Control+Enter");
    await other.waitForSelector(".commentThread");
    expect(await other.textContent(".commentThread .commentBody")).toBe("＜30 件に減った。確認してほしい");
    expect(await other.inputValue(".talkPane textarea")).toBe("");
    // 印: 上の欄とパネル
    expect(await other.textContent("#dashComments")).toBe("コメント1");
    expect(await other.textContent("[data-panel=p1] .panelTalk")).toBe("1");
    expect(await other.locator("[data-panel=p2] .panelTalk").count()).toBe(0);
  });

  it("答えが届かずに書き直しても 1 つ", async () => {
    const lost = async (route: Route) => { await fetchAsPage(route); await route.abort(); };
    await other.route("**/mikage/dashboards/comment", lost);
    await other.selectOption(".talkPane [aria-label=コメントの対象]", "");
    await other.fill(".talkPane textarea[aria-label=画面全体にコメント]", "月曜の打ち合わせで使う");
    await other.click(".talkPane button:has-text('送信')");
    await other.waitForSelector("#status .msg.bad:has-text('コメントの記入に失敗')", { timeout: 30_000 });
    await other.unroute("**/mikage/dashboards/comment", lost);
    expect(await other.inputValue(".talkPane textarea")).toBe("月曜の打ち合わせで使う");
    await other.click(".talkPane button:has-text('送信')");
    await other.waitForFunction(() => document.querySelector("#dashComments")?.textContent === "コメント2");
    await other.click(".talkPane button:has-text('すべて表示')");
    expect(await other.locator(".commentThread").count()).toBe(2);
  });

  it("答えが届かないまま、別のところに別のことを書いても捨てない", async () => {
    const lost = async (route: Route) => { await fetchAsPage(route); await route.abort(); };
    const bodies = () => other.evaluate(async (dash) => {
      const v = (await (await fetch(`mikage/dashboards/comments?id=${dash}`)).json()) as { items: { id: string; body: string; panel: string }[] };
      return v.items.map((c) => `${c.panel}:${c.body}`);
    }, id);
    const before = await bodies();
    await other.route("**/mikage/dashboards/comment", lost);
    await other.fill(".talkPane textarea[aria-label=画面全体にコメント]", "届いたか分からない");
    await other.click(".talkPane button:has-text('送信')");
    await expect.poll(() => bodies()).toContain(":届いたか分からない");
    await other.waitForFunction(() => !(document.querySelector(".talkPane textarea") as HTMLTextAreaElement).disabled);
    await other.unroute("**/mikage/dashboards/comment", lost);
    await other.selectOption(".talkPane [aria-label=コメントの対象]", "p2");
    await other.fill(".talkPane textarea[aria-label='「画像の件数」にコメント']", "画像の数を見直す");
    await other.click(".talkPane button:has-text('送信')");
    await other.waitForFunction(() => (document.querySelector(".talkPane textarea") as HTMLTextAreaElement).value === "");
    expect((await bodies()).filter((x) => !before.includes(x)).sort()).toEqual([":届いたか分からない", "p2:画像の数を見直す"]);
    // 後片付け
    for (const text of ["届いたか分からない", "画像の数を見直す"]) {
      await other.locator(".commentThread", { hasText: text }).locator("[aria-label$='のコメントを削除']").click();
      await sure(other, "削除");
      await other.locator(".commentThread", { hasText: text }).waitFor({ state: "detached" });
    }
    await other.selectOption(".talkPane [aria-label=コメントの対象]", "");
  });

  it("作った人が見て「この表示にする」・返信・対応済み", async () => {
    await mine.click("button:has-text('更新')");
    await mine.waitForFunction(() => document.querySelector("#dashComments")?.textContent === "コメント2", null, { timeout: 30_000 });
    expect((await state(mine)).period).toBe("30d");
    await mine.click("[data-panel=p1] .panelTalk");
    const card = mine.locator(".commentThread");
    expect(await card.count()).toBe(1);
    expect(await card.locator(".commentState").textContent()).toBe("投稿時: 直近 7 日・船舶");
    await card.locator("button:has-text('この表示を再現')").click();
    expect(await state(mine)).toMatchObject({ period: "7d", values: { 種類: "船舶" } });
    await card.locator("button:has-text('返信')").click();
    await mine.fill(".commentThread textarea", "画像を確認した");
    await mine.click(".commentThread button:has-text('返信')");
    await mine.waitForFunction(() => document.querySelectorAll(".commentThread .commentRow").length === 2);
    await mine.click(".commentThread button:has-text('対応済みにする')");
    await mine.waitForFunction(() => document.querySelector("#dashComments")?.textContent === "コメント1");
    expect(await mine.locator(".commentThread").count()).toBe(0);
    expect(await mine.locator(".panelTalk").count()).toBe(0);
    await mine.click(".talkPane label:has-text('対応済みも表示')");
    expect(await mine.textContent(".commentThread")).toContain("対応済み（root）");
  });

  it("ほかの人は、ほかの人の返信がある自分のコメントを消せない。作った人は話ごと消せる", async () => {
    await other.click("button:has-text('更新')");
    await other.click(".talkPane label:has-text('対応済みも表示')");
    await other.waitForSelector(".commentThread[data-done]");
    expect(await other.locator(".commentThread[data-done] [aria-label$='のコメントを削除']").count()).toBe(0);
    expect(await other.locator(".commentThread:not([data-done]) [aria-label$='のコメントを削除']").count()).toBe(1);
    await mine.click(".commentThread [aria-label='suzuki のコメントを削除']");
    expect(await mine.textContent("dialog.modal")).toContain("suzuki のコメントを削除（返信 1 件も）");
    await sure(mine, "削除");
    await mine.waitForFunction(() => document.querySelectorAll(".commentThread").length === 0);
  });

  it("部品「通知の流れ」に出て、押すとそのコメントが開く", async () => {
    await other.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.create([{ ...(d.blankPanel("text") as object), kind: "view", title: "流れ", view: { part: "notices", target: null, opts: { kinds: ["comment"] } }, w: 6, h: 6 }], [], []);
    });
    const row = other.locator(".noticeItem[data-kind=comment]", { hasText: "月曜の打ち合わせで使う" });
    await row.waitFor({ timeout: 30_000 });
    expect(await row.textContent()).toContain(`「${TITLE}」・画面全体`);
    // 編集中は開けない（保存かやめるのあと）
    await other.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.editing.value = false; d.dirty.value = false; });
    await row.locator("button").click();
    await other.waitForSelector(".talkPane[aria-label=コメント] .commentThread", { timeout: 30_000 });
    expect((await state(other)).item.id).toBe(id);
  });
});

describe("変更履歴", () => {
  it("保存するたびに、変えたことが文で残る", async () => {
    await mine.click("#dashEdit");
    expect(await mine.locator("#dashHistory").count()).toBe(0);
    expect(await mine.locator("#dashComments").count()).toBe(1);
    await mine.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      d.removePanel("p2");
      d.setItemProps({ title: "コメントの試し（改）" });
    });
    await saved(mine);
    await mine.click("#dashHistory");
    await mine.waitForSelector(".versionRow[data-revision='2']");
    expect(await mine.locator(".versionRow[data-revision='2'] .versionChanges li").allTextContents()).toEqual(
      expect.arrayContaining(["題名を「コメントの試し」から「コメントの試し（改）」に変更", "数値「画像の件数」を削除"]));
    expect(await mine.textContent(".versionRow[data-revision='1'] .versionChanges")).toBe("新しく作成");
    expect(await mine.locator(".versionRow[data-revision='2'] button").count()).toBe(0);
  });

  it("この版を見る: 見るだけ。今の版に戻れる", async () => {
    await mine.click(".versionRow[data-revision='1'] button:has-text('この版を表示')");
    await mine.waitForSelector(".versionBar");
    expect(await state(mine)).toMatchObject({ panels: ["種類の件数", "画像の件数"], item: { title: "コメントの試し（改）" } });
    expect(await mine.textContent("#dashTitle")).toBe(TITLE); // 題もその版のもの
    expect(await mine.locator("#dashEdit").count()).toBe(0);
    await mine.click(".versionBar button:has-text('現在の版に戻る')");
    await mine.waitForFunction(() => !document.querySelector(".versionBar"));
    expect((await state(mine)).panels).toEqual(["種類の件数"]);
    expect(await mine.textContent("#dashTitle")).toBe("コメントの試し（改）");
    expect(await mine.locator("#dashEdit").count()).toBe(1);
  });

  it("ほかの人は戻せない。前の版を自分のものとして複製できる", async () => {
    await open(other);
    await other.click("#dashHistory");
    await other.waitForSelector(".versionRow[data-revision='1']");
    expect(await other.locator(".versionRow button:has-text('この版に戻す')").count()).toBe(0);
    await other.click(".versionRow[data-revision='1'] button:has-text('複製')");
    await other.waitForFunction(() => ((window as unknown as Win).__analysis.dash.item.value as { title: string }).title.endsWith("（コピー）"), null, { timeout: 30_000 });
    expect(await state(other)).toMatchObject({ panels: ["種類の件数", "画像の件数"], item: { title: `${TITLE}（コピー）` } });
    await other.click("#dashHistory");
    await other.waitForSelector(".versionRow");
    expect(await other.textContent(".versionRow .versionChanges")).toBe("「コメントの試し（改）」の版 1 を複製");
    await other.evaluate(async () => {
      const d = (window as unknown as Win).__analysis.dash;
      const it = d.item.value as { id: string; revision: number };
      await fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: it.id, revision: it.revision }) });
    });
  });

  it("この版に戻す: 前の版の中身を新しい版として保存", async () => {
    await mine.click(".versionRow[data-revision='1'] button:has-text('この版に戻す')");
    await sure(mine, "戻す");
    await mine.waitForSelector(".versionRow[data-revision='3']", { timeout: 30_000 });
    expect(await mine.textContent(".versionRow[data-revision='3'] .versionChanges")).toBe("版 1 に戻す");
    expect(await state(mine)).toMatchObject({ panels: ["種類の件数", "画像の件数"], item: { title: TITLE, revision: 3 }, editing: false });
    // 前の版も残る
    expect(await mine.locator(".versionRow").count()).toBe(3);
  });

  it("編集をやめると、変えた題名も元に戻る", async () => {
    await mine.click("#dashEdit");
    await mine.evaluate(() => (window as unknown as Win).__analysis.dash.setItemProps({ title: "書きかけ" }));
    await mine.click("button:has-text('取消')");
    await sure(mine, "破棄");
    await mine.waitForSelector("#dashEdit");
    expect(await mine.textContent("#dashTitle")).toBe(TITLE);
  });

  it("大画面用のダッシュボードでは、コメントを出さない（履歴は出す）", async () => {
    await mine.click("#dashEdit");
    await mine.evaluate(() => (window as unknown as Win).__analysis.dash.setLayoutProps({ use: "wall" }));
    await saved(mine);
    expect(await mine.locator("#dashComments").count()).toBe(0);
    expect(await mine.locator("#dashHistory").count()).toBe(1);
  });

  it("ページは ArcGIS へ書かない・誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
