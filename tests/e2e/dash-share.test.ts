// ダッシュボードのチームでの共有（2026-12-23 tsudo「全部作る」）: 書くのは MIKAGE（mikage/dashboards/share・owner）。
// 作成者（root）・同じチーム 第1班 の人（yamada）・ほかのチームの人（sato）の 3 つの MIKAGE で、共有の窓・一覧の「共有された」・
// 共有された人の編集と保存・見るだけ・作成者の変更を確かめる。作ったダッシュボードは最後に消す（模擬サーバーのデータはほかの e2e と共有）。
import { spawn, type ChildProcess } from "node:child_process";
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
const TITLE = "共有の試し";
let id = "";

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

const item = (page: Page) => page.evaluate(() => (window as unknown as Win).__analysis.dash.item.value as { id: string; title: string; owner: string; role: string; shared: boolean; revision: number; members: { kind: string; name: string; role: string }[] });
const open = (page: Page) => page.evaluate((x) => (window as unknown as Win).__analysis.dash.open(x), id);
/** 一覧に戻って読み直し、タブを開いて、カードの題と札を読む。 */
async function cards(page: Page, tab: string): Promise<string[]> {
  if (await page.locator("[aria-label='一覧に戻る']").count()) await page.click("[aria-label='一覧に戻る']");
  await page.waitForSelector("#dashNew");
  await page.evaluate(() => (window as unknown as Win).__analysis.dash.loadList());
  await page.click(`[role=tab]:has-text("${tab}")`);
  return page.locator(".dashItem", { hasText: TITLE }).evaluateAll((all) => all.map((x) => [...x.querySelectorAll("[data-slot=badge]")].map((b) => b.textContent).join("|")));
}
const members = (page: Page) => page.locator("#shareDialog .memberRow").evaluateAll((all) => all.map((x) => (x as HTMLElement).dataset.member));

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
  for (const page of [root, yamada]) {
    await page?.evaluate(async (title) => {
      const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string; mine: boolean }[] };
      for (const x of v.items) if (x.mine && x.title.startsWith(title)) await fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: x.id }) });
    }, TITLE).catch(() => {});
  }
  await browser?.close();
  for (const s of servers) s.kill();
});

describe("チームでの共有", () => {
  it("チームの表を読み終えるまでは、打った名前を人として足せない", async () => {
    let read = () => {};
    const gate = new Promise<void>((ok) => { read = ok; });
    const TEAMS = "**/Requests/FeatureServer/2/query*";
    await root.route(TEAMS, async (route) => { await gate; await route.continue(); });
    await root.click("#dashPeople");
    const name = "[aria-label='チームか人を追加']";
    await root.fill(name, "第1班");
    await root.waitForSelector("#shareDialog :text('チームと人を読み込み中')");
    expect(await root.locator("[role=option]").count()).toBe(0);
    expect(await root.isDisabled("#shareAdd")).toBe(true);
    // 読み終えると、打ってある名前のチームが候補に
    read();
    await root.waitForSelector("[role=option]:has-text('第1班')");
    expect(await root.locator("[role=option]").allTextContents()).toEqual(["第第1班チーム"]);
    await root.click("#shareAdd");
    expect(await root.textContent("[data-member='第1班']")).toContain("チーム");
    await root.unroute(TEAMS);
    await root.keyboard.press("Escape");
    await root.waitForSelector("#shareDialog", { state: "detached" });
  });

  it("作成者がチームと人を選んで共有する", async () => {
    await root.click("#dashPeople");
    await root.waitForSelector("#shareDialog");
    expect(await members(root)).toEqual(["root"]);
    expect(await root.isDisabled("#shareSave")).toBe(true);
    // 打つと候補（チーム → 人）。↓ と Enter でも選べる
    await root.fill("[aria-label='チームか人を追加']", "第");
    await root.waitForSelector("[role=option]:has-text('第1班')");
    expect(await root.locator("[role=option]").allTextContents()).toEqual(["第第1班チーム", "第第2班チーム", "第第このユーザー名の人"]);
    await root.press("[aria-label='チームか人を追加']", "Enter");
    expect(await root.inputValue("[aria-label='チームか人を追加']")).toBe("第1班");
    await root.click("#shareAdd");
    await root.fill("[aria-label='チームか人を追加']", "sato");
    await root.selectOption("[aria-label='追加する相手ができること']", "view");
    await root.click("[role=option]:has-text('sato')");
    await root.click("#shareAdd");
    expect(await members(root)).toEqual(["root", "第1班", "sato"]);
    expect(await root.textContent("[data-member=sato]")).toContain("第2班");
    await root.click("#shareDialog label:has-text('全員の一覧に表示')");
    await root.click("#shareSave");
    await root.waitForSelector("#shareDialog", { state: "detached" });
    const now = await item(root);
    expect([now.shared, now.revision, now.members]).toEqual([false, 1, [{ kind: "team", name: "第1班", role: "edit" }, { kind: "user", name: "sato", role: "view" }]]);
    expect(await cards(root, "自分の")).toEqual(["第1班 ほか 1 と共有"]);
  });

  it("共有された人の一覧に出る（全員の一覧には出ない）", async () => {
    expect([await cards(yamada, "共有された"), await cards(yamada, "全員の"), await cards(yamada, "自分の")]).toEqual([["編集できる"], [], []]);
    expect([await cards(sato, "共有された"), await cards(sato, "全員の")]).toEqual([["見るだけ"], []]);
  });

  it("「編集できる」人が直して保存する。削除と共有の変更は作成者だけ", async () => {
    await open(yamada);
    await yamada.click("#dashEdit");
    await yamada.click("#dashMore");
    expect(await yamada.locator("[role=menuitem]:has-text('削除…')").count()).toBe(0);
    await yamada.keyboard.press("Escape");
    await yamada.click("button:has-text('設定…')");
    await yamada.waitForSelector("[role=dialog]:has-text('ダッシュボードの設定')");
    expect(await yamada.locator("[role=dialog]:has-text('ダッシュボードの設定') :text('第1班 ほか 1 と共有')").count()).toBe(1);
    await yamada.fill("[aria-label='ダッシュボードの題']", `${TITLE}（直し）`);
    await yamada.click("[role=dialog] button:has-text('反映')");
    await yamada.click("#dashSave");
    await yamada.waitForSelector("#dashEdit", { timeout: 30_000 });
    const now = await item(yamada);
    expect([now.title, now.owner, now.role, now.revision, now.shared]).toEqual([`${TITLE}（直し）`, "root", "edit", 2, false]);
    // 履歴には、保存した人の名前で
    await yamada.click("#dashHistory");
    await yamada.waitForSelector(".versionRow[data-revision='2']");
    expect(await yamada.textContent(".versionRow[data-revision='2']")).toContain("yamada");
    expect(await yamada.locator(".versionRow[data-revision='1'] button:has-text('この版に戻す')").count()).toBe(1);
    // 共有の窓は見るだけ
    await yamada.click("#dashPeople");
    expect(await members(yamada)).toEqual(["root", "第1班", "sato"]);
    expect(await yamada.locator("#shareAdd, #shareSave, #shareOwner").count()).toBe(0);
    await yamada.click("#shareDialog button:has-text('閉じる')");
  });

  it("「見るだけ」の人は編集できない（複製はできる）", async () => {
    await open(sato);
    await sato.waitForSelector("#dashCopy");
    expect((await item(sato)).title).toBe(`${TITLE}（直し）`);
    expect(await sato.locator("#dashEdit").count()).toBe(0);
    await sato.click("#dashHistory");
    await sato.waitForSelector(".versionRow[data-revision='1']");
    expect(await sato.locator("button:has-text('この版に戻す')").count()).toBe(0);
  });

  it("作成者を変えると、前の作成者は「編集できる」相手に残る", async () => {
    await open(root);
    await root.click("#dashPeople");
    await root.click("#shareOwner");
    expect(await root.isDisabled("#shareOwnerOk")).toBe(true);
    await root.fill("[aria-label='新しい作成者']", "yama");
    await root.click("[role=option]:has-text('yamada')");
    await root.click("#shareOwnerOk");
    await root.waitForSelector("#shareDialog", { state: "detached" });
    const now = await item(root);
    expect([now.owner, now.role, now.members.map((m) => `${m.name}:${m.role}`)]).toEqual(["yamada", "edit", ["root:edit", "第1班:edit", "sato:view"]]);
    expect(await cards(root, "共有された")).toEqual(["編集できる"]);
    expect(await cards(yamada, "自分の")).toEqual(["root ほか 2 と共有"]);
  });

  it("ブラウザからの書き込みと、ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
