// タブ「チケット」の計画（スプリント・リリース・カレンダー）・ロードマップ・レポート: 窓口の見本（./tickets-fake-more.ts）につないだページで。
import type { Server } from "node:http";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TicketsFake, serveTickets } from "./tickets-fake";
import { withMore } from "./tickets-fake-more";

let browser: Browser;
let server: Server;
let page: Page;
let url = "";
const fake = withMore(new TicketsFake());
const errors: string[] = [];
const id = (no: number) => `TK-${String(no).padStart(8, "0")}`;
const row = (no: number) => fake.rows.get(id(no))!;
const last = (path: string) => fake.asked.filter((x) => x.path === path).at(-1)?.body;
const lane = (name: string) => page.getByRole("region", { name, exact: true });
const nos = (l: Locator) => l.locator("li[data-ticket]").evaluateAll((list) => list.map((x) => Number((x as HTMLElement).dataset.ticket!.slice(4))));
const open = async (screen: string, ready: string) => {
  await page.goto(`${url}#tickets/TP-DEV00001/${screen}`);
  await page.waitForSelector(ready);
};

beforeAll(async () => {
  ({ url, server } = await serveTickets(fake));
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
});

afterAll(async () => {
  await browser?.close();
  server?.close();
});

describe("スプリントとリリース", () => {
  it("計画なしから、ドラッグでスプリントに入れる", async () => {
    await open("plan", "#ticketPlan section");
    await page.locator("li[data-ticket='TKT-000109']").dragTo(lane("1 月後半"));
    await expect.poll(() => row(109).sprint).toBe("TN-00000003");
    await expect.poll(() => nos(lane("1 月後半"))).toEqual([109]);
    expect(await nos(lane("計画なし"))).not.toContain(109);
  });

  it("行に入った直後に離しても受ける（dragenter で断ると、ブラウザは drop を出さない）", async () => {
    // Playwright のドラッグは dragenter の答えを見ないので、行に直接送る
    const taken = await lane("1 月前半").locator("li[data-ticket]").first().evaluate((li) => {
      const send = (type: string) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.setData("application/x-mikage-ticket", "TK-00000109");
        const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer });
        li.dispatchEvent(e);
        return e.defaultPrevented;
      };
      const ok = send("dragenter");
      send("dragleave");
      return ok;
    });
    expect(taken).toBe(true);
  });

  it("並べ替え: 前のチケットとの間の順番になる", async () => {
    const before = await nos(lane("1 月前半"));
    await lane("1 月前半").getByRole("button", { name: "TKT-000128の操作" }).click();
    await page.getByRole("menuitem", { name: "上へ" }).click();
    const at = before.indexOf(128);
    const after = before.filter((x) => x !== 128);
    after.splice(at - 1, 0, 128);
    await expect.poll(() => nos(lane("1 月前半"))).toEqual(after);
    expect(last("save").set).toEqual({ rank: row(128).rank });
  });

  it("選んだいくつかを、まとめて移す", async () => {
    for (const no of [112, 116]) await page.getByRole("checkbox", { name: `TKT-000${no}を選択` }).click();
    await page.getByRole("button", { name: "移す先" }).click();
    await page.getByRole("menuitem", { name: "1 月後半" }).click();
    await expect.poll(() => nos(lane("1 月後半"))).toEqual([109, 112, 116]);
    expect(last("bulk")).toEqual({ ids: [id(112), id(116)], set: { sprint: "TN-00000003" } });
  });

  it("見積もりをその場で", async () => {
    const box = page.getByRole("textbox", { name: "TKT-000109の見積もり（時間）" });
    await box.fill("2.5");
    await box.press("Enter");
    await expect.poll(() => row(109).estimate).toBe(2.5);
    await expect.poll(() => lane("1 月後半").innerText()).toContain("3 件・見積もり 2.5 時間");
  });

  it("新しいスプリント: 続きの名前と日付が入っている", async () => {
    await page.getByRole("button", { name: "新しいスプリント" }).click();
    const box = page.getByRole("dialog", { name: "新しいスプリント" });
    expect(await box.getByLabel("名前").inputValue()).toBe("2 月前半");
    const prior = fake.home.plans.find((p) => p.id === "TN-00000003")!;
    await box.getByRole("button", { name: "作成" }).click();
    await lane("2 月前半").waitFor();
    const made = fake.home.plans.at(-1)!;
    expect(made.id).toMatch(/^TN-/);
    expect([made.type, made.status, made.start! - prior.end!]).toEqual(["SPRINT", "PLANNED", 1000]);
  });

  it("終了: 終わらなかったチケットは次のスプリントへ", async () => {
    await lane("1 月前半").getByRole("button", { name: "終了…" }).click();
    const box = page.getByRole("dialog");
    expect(await box.innerText()).toContain("完了 1 件・終わらなかったチケット 4 件");
    await box.getByRole("button", { name: "終了", exact: true }).click();
    await expect.poll(() => nos(lane("1 月後半"))).toEqual(expect.arrayContaining([109, 112, 116, 119, 127, 128, 131]));
    expect(last("plan_finish")).toEqual({ id: "TN-00000001", to: "TN-00000003" });
    expect(await lane("1 月前半").count()).toBe(0);
  });

  it("リリースノートの下書きをコピー", async () => {
    await page.getByRole("radio", { name: "リリース" }).click();
    await page.getByRole("button", { name: "1 月リリースの操作" }).click();
    await page.getByRole("menuitem", { name: "リリースノート" }).click();
    const text = page.getByRole("textbox", { name: "リリースノートの下書き" });
    await expect.poll(() => text.inputValue()).toContain("地図に昼と夜の境目を重ねたい（TKT-000120）");
    await page.getByRole("dialog").getByRole("button", { name: "コピー" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("# 1 月リリース");
    await page.keyboard.press("Escape");
  });

  it("カレンダー: 別の日へドラッグすると期限が変わる", async () => {
    await page.getByRole("radio", { name: "カレンダー" }).click();
    const item = page.locator("#ticketCalendar [data-ticket='TKT-000128']").first();
    const [a, due] = [(await item.boundingBox())!, row(128).due!];
    // 帯の幅がほぼ 1 日の幅。右の端の日なら左へ、ほかは右へ 1 日
    const right = a.x + a.width * 1.5 < 1580;
    await page.mouse.move(a.x + a.width / 2, a.y + 8);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 20, a.y + 10, { steps: 4 });
    await page.mouse.move(a.x + a.width / 2 + (right ? 1 : -1) * a.width, a.y + 10, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => row(128).due).toBe(due + (right ? 1 : -1) * 86_400_000);
  });
});

describe("ロードマップ", () => {
  it("帯をドラッグすると、開始日と期限が動く", async () => {
    await open("roadmap", "#ticketRoadmap [data-bar]");
    const { start, due } = row(119);
    const b = (await page.locator("[data-bar='TKT-000119']").boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + 8);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 14 * 3, b.y + 8, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => row(119).start).toBe(start! + 3 * 86_400_000);
    expect(row(119).due).toBe(due! + 3 * 86_400_000);
    expect(await page.locator("[role=complementary]").count()).toBe(0);
  });

  it("先に終わらせるチケットが間に合わないと、線が赤", async () => {
    expect(await page.locator("[data-arrow=late]").count()).toBe(1);
    expect(await page.getByRole("toolbar", { name: "ロードマップ" }).innerText()).toContain("前後関係に間に合わない所 1 か所");
  });

  it("日付のないチケットは、行の上をドラッグして日付を付ける", async () => {
    expect([row(116).start, row(116).due]).toEqual([null, null]);
    await page.getByRole("checkbox", { name: /日付なしも/ }).click();
    const line = page.locator("[data-ticket='TKT-000116'] > div").last();
    const b = (await line.boundingBox())!;
    const y = b.y + b.height / 2;
    await page.mouse.move(700, y);
    await page.mouse.down();
    await page.mouse.move(700 + 14 * 2, y, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => row(116).due).not.toBeNull();
    expect(Math.round((row(116).due! - row(116).start!) / 86_400_000)).toBe(3);
  });
});

describe("レポート", () => {
  it("期間とプロジェクトを付けて聞き、数と表を出す", async () => {
    await open("report", "#ticketReport canvas");
    expect(await page.getByRole("group", { name: "初動の目標" }).innerText()).toContain("87%");
    const box = page.getByRole("region", { name: "内訳" });
    await box.getByRole("combobox").selectOption("assignee");
    await box.getByRole("button", { name: "表で表示" }).click();
    expect(await box.getByRole("table").innerText()).toContain("佐藤");
    await page.getByRole("toolbar", { name: "レポート" }).getByRole("combobox").selectOption("90");
    await expect.poll(() => fake.asked.filter((x) => x.path === "report").length).toBeGreaterThan(1);
  });

  it("ページの誤りなし", () => expect(errors).toEqual([]));
});
