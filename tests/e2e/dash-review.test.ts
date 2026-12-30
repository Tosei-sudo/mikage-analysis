// ダッシュボードの「承認してから公開」（2026-12-23 tsudo「全部作る」「編集できる人（申請者以外）」）: 書くのは MIKAGE（mikage/dashboards/…）。
// 作成者（root）・「編集できる」同じチーム 第1班 の人（yamada）・見るだけの人（sato）の 3 つの MIKAGE で、保存が確認用に入ること・
// 申請 → 差し戻し → 申請 → 承認・開いたままの画面が新しい版に気付くこと・承認なしの公開・確認用の削除を確かめる。
// 作ったダッシュボードは最後に消す（模擬サーバーのデータはほかの e2e と共有）。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const servers: ChildProcess[] = [];
const errors: string[] = [];
const writes: string[] = [];
let browser: Browser;
let root: Page;
let yamada: Page;
let sato: Page;

/** 担当は「観測記録の担当」だけ（何も渡さないと、担当「管理者」の機能も使える人になる）。 */
function start(user: string): Promise<string> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), "--roles", "OBSERVER"], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, USERNAME: user } });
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

type Sig = { value: unknown };
type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, Sig & ((...a: unknown[]) => unknown)> } };
interface Item { id: string; title: string; revision: number; publishing: string; published?: number; draftOf?: string; draft?: { id: string; revision: number }; asked?: { state: string; by: string } | null }
const TITLE = "公開の試し";
let id = "";

async function openPage(user: string): Promise<Page> {
  const url = await start(user);
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.setDefaultTimeout(10_000);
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

const item = (page: Page) => page.evaluate(() => (window as unknown as Win).__analysis.dash.item.value as Item);
const open = (page: Page, which = id) => page.evaluate((x) => (window as unknown as Win).__analysis.dash.open(x), which);
const titles = (page: Page) => page.locator(".dashGrid [data-panel] h3").allTextContents();
const post = (page: Page, path: string, body: object) => page.evaluate(async ([p, b]) => {
  const res = await fetch(`mikage/dashboards/${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
  return (await res.json()) as { item?: Item; error?: { message: string } };
}, [path, body] as const);
/** 件数のパネルの題を変え（add なら 1 枚足し）て、確認用に保存する。 */
async function edit(page: Page, title: string, add = ""): Promise<void> {
  await page.click("#dashEdit");
  await page.waitForSelector("#dashSave");
  await page.evaluate(([t, more]) => {
    const d = (window as unknown as Win).__analysis.dash;
    const p = (d.layout.value as { panels: { id: string }[] }).panels.find((x) => x.id === "p1")!;
    d.putPanel({ ...p, title: t });
    if (more) d.putPanel({ ...(d.blankPanel("table") as object), id: "p9", title: more, x: 6, y: 0, w: 4, h: 3, text: "SELECT COUNT(*) AS 枚数 FROM TBL_IMAGE_CATALOG" });
  }, [title, add]);
  await page.click("#dashSave");
  await page.waitForSelector("#dashEdit", { timeout: 30_000 });
}
const bar = (page: Page) => page.textContent(".reviewBar");
const ok = (page: Page, word: string) => page.click(`dialog.modal button:text-is("${word}")`);

beforeAll(async () => {
  browser = await chromium.launch();
  [root, yamada, sato] = await Promise.all(["root", "yamada", "sato"].map(openPage));
  await root.evaluate((title) => {
    const d = (window as unknown as Win).__analysis.dash;
    d.create([{ ...(d.blankPanel("number") as object), id: "p1", title: "画像の件数", w: 4, h: 3, text: "SELECT COUNT(*) AS n FROM TBL_IMAGE_CATALOG" }], [], [], { title });
  }, TITLE);
  await root.click("#dashSave");
  await root.waitForSelector("#dashEdit", { timeout: 30_000 });
  id = (await item(root)).id;
});
afterAll(async () => {
  await root?.evaluate(async (title) => {
    const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string; mine: boolean }[] };
    for (const x of v.items) if (x.mine && x.title.startsWith(title)) await fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: x.id }) });
  }, TITLE).catch(() => {});
  await browser?.close();
  for (const s of servers) s.kill();
});

// 落ちたとき: それぞれの画面が何を出していたか
afterEach(async (c) => {
  if (c.task.result?.state !== "fail") return;
  for (const page of [root, yamada, sato]) console.log(JSON.stringify(await page.evaluate(() => { const { layout: _l, ...it } = (window as unknown as Win).__analysis.dash.item.value as Item & { layout: unknown }; return it; }).catch(String)));
});

describe("承認してから公開", () => {
  it("作成者が「共有…」の窓で公開の仕方を変える（承認できる人がいなければ不可）", async () => {
    await root.click("#dashPeople");
    await root.selectOption("#sharePublishing", "review");
    expect(await root.textContent("#shareDialog")).toContain("承認できる人なし");
    expect(await root.isDisabled("#shareSave")).toBe(true);
    for (const [name, role] of [["第1班", "edit"], ["sato", "view"]]) {
      await root.fill("[aria-label='チームか人を追加']", name);
      await root.click(`[role=option]:has-text('${name}')`);
      await root.selectOption("[aria-label='追加する相手ができること']", role);
      await root.click("#shareAdd");
    }
    await root.click("#shareSave");
    await root.waitForSelector("#shareDialog", { state: "detached" });
    expect(await item(root)).toMatchObject({ id, publishing: "review", revision: 1 });
    expect(await root.locator("#dashDraft").count()).toBe(0);
  });

  it("保存は確認用に入り、公開中は変わらない", async () => {
    await open(yamada);
    await open(sato);
    await yamada.click("#dashEdit");
    expect(await yamada.textContent("#dashDraft")).toBe("確認用");
    // 保存する前にやめると、確認用は残らない
    await yamada.click("button:text-is('やめる')");
    expect(await item(yamada)).toMatchObject({ id, revision: 1 });
    await edit(yamada, "画像の数", "画像の表");
    const draft = await item(yamada);
    expect(draft).toMatchObject({ id: id.replace("DB-", "DR-"), draftOf: id, revision: 1, asked: null });
    expect(await yamada.evaluate(() => location.hash)).toContain(draft.id);
    await yamada.waitForSelector("#reviewDiff:has-text('変更 2 か所')");
    expect(await bar(yamada)).toContain("公開前の確認用");
    // 切り替えると公開中。見るだけの人には、確認用のことは出ない
    await yamada.click("#dashDraft button:text-is('公開中')");
    await yamada.waitForFunction((x) => ((window as unknown as Win).__analysis.dash.item.value as Item).id === x, id);
    expect(await titles(yamada)).toEqual(["画像の件数"]);
    await yamada.click("#dashDraft button:text-is('確認用')");
    await yamada.waitForSelector(".reviewBar");
    expect((await titles(yamada)).sort()).toEqual(["画像の数", "画像の表"]);
    await open(sato);
    expect(await titles(sato)).toEqual(["画像の件数"]);
    expect(await sato.locator("#dashDraft, #dashEdit").count()).toBe(0);
  });

  it("申請した人は承認できず、ほかの「編集できる」人には一覧と帯・違いの欄が出る", async () => {
    await yamada.click("#reviewAsk");
    await yamada.fill("[aria-label='申請のメモ']", "題を直しました");
    await yamada.click("#reviewGo");
    await yamada.waitForSelector("#reviewUnask");
    expect(await yamada.locator("#reviewPublish, #reviewReturn").count()).toBe(0);
    expect(await bar(yamada)).toContain("公開を申請中");
    await root.click("[aria-label='一覧に戻る']");
    await root.waitForSelector("[role=tab]:has-text('公開の申請 1')", { timeout: 20_000 });
    expect(await root.textContent(`.dashItem:has-text('${TITLE}')`)).toContain("公開を申請中");
    await root.click("[role=tab]:has-text('公開の申請')");
    await root.click(`.dashItem:has-text('${TITLE}')`);
    await root.waitForSelector(".reviewPane");
    expect(await bar(root)).toMatch(/yamada が公開を申請（.+）: 題を直しました/);
    await root.waitForSelector(".reviewRows li");
    expect(await root.locator(".reviewRows li").evaluateAll((all) => all.map((x) => `${(x as HTMLElement).dataset.mark} ${x.querySelector("button")?.textContent}`)))
      .toEqual(["changed 数値「画像の数」の題", "added 表「画像の表」"]);
    await root.waitForSelector(".reviewChecks li:has-text('2 枚のパネルをすべて読み込み')");
    // パネルの印は、欄を開いている間だけ
    expect(await root.locator(".panelMark").allTextContents()).toEqual(["変更", "追加"]);
    await root.click("[aria-label='公開の確認の欄を閉じる']");
    expect(await root.locator(".panelMark").count()).toBe(0);
  });

  it("差し戻しは理由が要り、開いたままの申請した人の画面にも出る", async () => {
    await root.click("#reviewReturn");
    expect(await root.isDisabled("#reviewGo")).toBe(true);
    await root.fill("[aria-label='差し戻しの理由']", "単位を題に入れる");
    await root.click("#reviewGo");
    await root.waitForSelector(".reviewBar[data-state=returned]");
    await yamada.click("button:text-is('更新')");
    await yamada.waitForSelector(".reviewBar[data-state=returned]");
    expect(await bar(yamada)).toContain("root が差し戻し");
    expect(await bar(yamada)).toContain("単位を題に入れる");
    await edit(yamada, "画像の数（枚）", "画像の表");
    await yamada.click("#reviewAsk");
    await yamada.click("#reviewGo");
    await yamada.waitForSelector("#reviewUnask");
  });

  it("承認すると公開中に写り、開いたままの画面は新しい版に気付く", async () => {
    await open(root, id.replace("DB-", "DR-"));
    await root.click("#reviewPublish");
    await ok(root, "公開");
    await root.waitForFunction((x) => { const it = (window as unknown as Win).__analysis.dash.item.value as Item; return it.id === x && it.revision === 2; }, id);
    expect((await titles(root)).sort()).toEqual(["画像の数（枚）", "画像の表"]);
    expect(await root.locator("#dashDraft, .reviewBar").count()).toBe(0);
    await root.click("#dashHistory");
    await root.waitForSelector(".versionRow[data-revision='2'] .versionApproved:has-text('承認: root')");
    expect(await root.textContent(".versionRow[data-revision='2']")).toContain("yamada");
    // 見ていた人: 帯で知らせ、押すと新しい版
    await sato.click("button:text-is('更新')");
    await sato.waitForSelector(".newerBar:has-text('版 2 を公開')");
    expect(await titles(sato)).toEqual(["画像の件数"]);
    await sato.click("#takeNewer");
    await sato.waitForFunction(() => ((window as unknown as Win).__analysis.dash.item.value as Item).revision === 2);
    expect(await sato.locator(".newerBar").count()).toBe(0);
    // 確認用を見ていた人: 公開済みと分かり、公開中へ
    await yamada.click("button:text-is('更新')");
    await yamada.waitForSelector(".newerBar:has-text('公開済み')");
    await yamada.click("#takeNewer");
    await yamada.waitForFunction((x) => ((window as unknown as Win).__analysis.dash.item.value as Item).id === x, id);
  });

  it("作成者は承認なしで公開でき（履歴に残る）、大画面は次の更新で黙って入れ替わる", async () => {
    await sato.evaluate(() => { const l = (window as unknown as Win).__analysis.dash.layout; l.value = { ...(l.value as object), use: "wall" }; });
    await edit(root, "急ぎの件数");
    await root.click("#reviewMore");
    await root.click("#reviewAlone");
    await ok(root, "公開");
    await root.waitForFunction((x) => { const it = (window as unknown as Win).__analysis.dash.item.value as Item; return it.id === x && it.revision === 3; }, id);
    await root.waitForSelector(".versionRow[data-revision='3']:has-text('承認なしで公開')");
    await sato.evaluate(() => (window as unknown as Win).__analysis.dash.runAll());
    await sato.waitForFunction(() => ((window as unknown as Win).__analysis.dash.item.value as Item).revision === 3);
    expect(await titles(sato)).toContain("急ぎの件数");
  });

  it("前の版に戻すとすぐ反映・確認用があれば「編集」は続きから・確認用だけを消せる", async () => {
    await root.click(".versionRow[data-revision='1'] button:has-text('この版に戻す')");
    await ok(root, "戻す");
    await root.waitForFunction(() => ((window as unknown as Win).__analysis.dash.item.value as Item).revision === 4);
    expect(await titles(root)).toEqual(["画像の件数"]);
    await edit(root, "次の案");
    await open(yamada);
    await yamada.click("#dashEdit");
    await yamada.waitForSelector("#dashSave");
    expect(await titles(yamada)).toEqual(["次の案"]);
    await yamada.click("button:text-is('やめる')");
    await yamada.click("#reviewMore");
    await yamada.click("#reviewDrop");
    await ok(yamada, "削除");
    await yamada.waitForFunction((x) => ((window as unknown as Win).__analysis.dash.item.value as Item).id === x, id);
    expect(await item(yamada)).toMatchObject({ revision: 4 });
    expect(await yamada.locator("#dashDraft").count()).toBe(0);
  });

  it("確認用の編集中にほかの人が公開したら、自分の変更を今の公開中に合わせて次の確認用に", async () => {
    await edit(yamada, "件数（案）");
    await yamada.click("#dashEdit");
    await yamada.waitForSelector("#dashSave");
    await yamada.evaluate(() => { const d = (window as unknown as Win).__analysis.dash; d.putPanel({ ...(d.blankPanel("table") as object), id: "p8", title: "あとから", x: 6, y: 0, w: 4, h: 3, text: "SELECT 1 AS n" }); });
    await open(root, id.replace("DB-", "DR-"));
    await root.click("#reviewMore");
    await root.click("#reviewAlone");
    await ok(root, "公開");
    await root.waitForFunction((x) => { const it = (window as unknown as Win).__analysis.dash.item.value as Item; return it.id === x && it.revision === 5; }, id);
    await yamada.click("#dashSave");
    await yamada.waitForSelector("#dashEdit");
    expect(await item(yamada)).toMatchObject({ draftOf: id, revision: 1, published: 5 });
    await yamada.waitForSelector("#reviewDiff:has-text('変更 1 か所')");
    await yamada.click("#reviewMore");
    await yamada.click("#reviewDrop");
    await ok(yamada, "削除");
    await yamada.waitForFunction((x) => ((window as unknown as Win).__analysis.dash.item.value as Item).id === x, id);
  });

  it("画面を通さない頼みも、MIKAGE が決まりを守らせる", async () => {
    const layout = { format: "mikage-dashboard", version: 1, panels: [] };
    expect((await post(yamada, "save", { id, revision: 5, title: TITLE, layout })).error?.message).toContain("直接の保存は不可");
    expect((await post(sato, "save", { id: id.replace("DB-", "DR-"), revision: 0, title: TITLE, layout })).error?.message).toContain("変更不可");
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});
