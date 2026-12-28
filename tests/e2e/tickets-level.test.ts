// タブ「チケット」の機密区分（tsudo 2026-12-27「1 件ごとに付けて明日載せる」「プロジェクトごとに最大の機密区分を入れましょう」）:
// 1 件ごとの区分を選ぶ欄・一覧とかんばんの印・画面の帯・CSV と、プロジェクトの上限。窓口の見本（./tickets-fake.ts）につないだページで。
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { TicketsFake, serveTickets } from "./tickets-fake";

/** チケットの表は「注意」。印のない「公開」はどこにも出ない。表には符号で入る。 */
const CLASSIFICATION = {
  levels: [
    { code: "0", name: "公開" }, { code: "1", name: "注意", mark: "【注】", color: "#1d4ed8" },
    { code: "2", name: "秘密", mark: "【秘】", color: "#c2410c", note: "複製は許可制" }, { code: "3", name: "極秘", mark: "【極】", color: "#991b1b" },
  ],
  categories: [{ code: "B", name: "営業情報", mark: "営業" }, { code: "T", name: "技術情報", mark: "技術" }],
  default: "公開", tables: { TBL_TICKET: "注意" },
};
const DEV = "TP-DEV00001";
const AI = "TP-AI000001";

let browser: Browser;
let server: Server;
let page: Page;
let url = "";
const fake = new TicketsFake();
const errors: string[] = [];
const bar = () => page.getByRole("toolbar", { name: "チケット" });
const row = (no: string) => page.locator(`.ticketRow[data-ticket="${no}"]`);
const detail = () => page.getByRole("complementary", { name: "詳細" });
const band = () => page.getByRole("note", { name: "機密区分" }).first();
const levels = () => page.getByRole("radiogroup", { name: "機密区分のレベル" });
const go = (at: string) => page.evaluate((h) => { location.hash = h; }, `#tickets${at}`);
const lastSet = (path: string) => fake.asked.filter((x) => x.path === path).at(-1)?.body.set;

beforeAll(async () => {
  Object.assign(fake.project(DEV)!, { maxLevel: "2", can: { create: true, work: true, manage: true } });
  fake.rows.set("TK-00000143", { ...fake.find("TKT-000143"), level: "3//T" });
  fake.rows.set("TK-00000131", { ...fake.find("TKT-000131"), level: "2" });
  ({ url, server } = await serveTickets(fake, 0, { classification: CLASSIFICATION }));
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true })).newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${url}#tickets`);
  await row("TKT-000143").waitFor({ timeout: 30_000 });
});
afterAll(async () => {
  await browser?.close();
  server?.close();
});

it("一覧とかんばんの印は、表の区分より高いものだけ。帯は、出ているものまで上がる", async () => {
  expect(await row("TKT-000143").locator(".levelMark").innerText()).toContain("極秘");
  expect(await row("TKT-000131").locator(".levelMark").innerText()).toBe("秘密");
  expect(await row("TKT-000128").locator(".levelMark").count()).toBe(0);
  expect(await band().innerText()).toContain("極秘");
  await go(`/${DEV}/list`);
  await expect.poll(() => band().innerText()).toContain("秘密");
  await go(`/${AI}/board`);
  expect(await page.locator('.ticketCard[data-ticket="TKT-000143"] .levelMark').innerText()).toContain("極秘");
  await expect.poll(() => band().innerText()).toContain("極秘");
  await page.getByRole("tab", { name: "SQL・地図" }).click();
  await expect.poll(() => band().innerText()).toBe("注意");
  await page.getByRole("tab", { name: "チケット" }).click();
});

it("詳細で選ぶ: 表の区分から、プロジェクトの上限まで。情報の種類はいくつでも", async () => {
  await go("/TKT-000128");
  const fact = () => detail().getByRole("button", { name: "機密区分" });
  await fact().click();
  expect(await levels().getByRole("radio").allInnerTexts()).toEqual(["注意", "秘密"]);
  await page.getByText("プロジェクトの上限は「秘密」").waitFor();
  await levels().getByRole("radio", { name: "秘密" }).click();
  await page.getByRole("checkbox", { name: "営業情報" }).click();
  await page.keyboard.press("Escape"); // 取り消し
  await levels().waitFor({ state: "detached" });
  expect(fake.find("TKT-000128").level).toBe("");
  await fact().click();
  await levels().getByRole("radio", { name: "秘密" }).click();
  await page.getByRole("checkbox", { name: "営業情報" }).click();
  await page.getByRole("button", { name: "決定" }).click();
  await expect.poll(() => fake.find("TKT-000128").level).toBe("2//B");
  await expect.poll(() => fact().innerText()).toContain("営業情報");
  // 表の区分に戻すと、チケットの区分は空に
  await fact().click();
  await levels().getByRole("radio", { name: "注意" }).click();
  await page.getByRole("checkbox", { name: "営業情報" }).click();
  await page.getByRole("button", { name: "決定" }).click();
  await expect.poll(() => fake.find("TKT-000128").level).toBe("");
  await detail().getByRole("button", { name: "詳細を閉じる" }).click();
});

it("登録で選ぶ。上限の低いプロジェクトに替えると、超える区分は外れる", async () => {
  await go(`/${AI}/list`);
  await bar().getByRole("button", { name: "新規チケット" }).click();
  const box = page.getByRole("dialog").first();
  const pick = () => box.getByRole("button", { name: "機密区分" });
  await box.getByLabel("題名").fill("検出の結果の扱い");
  const choose = async (name: string) => {
    await pick().click();
    await levels().getByRole("radio", { name }).click();
    await page.getByRole("button", { name: "決定" }).click();
  };
  await choose("極秘");
  await expect.poll(() => pick().innerText()).toContain("極秘");
  await box.getByRole("button", { name: "プロジェクト", exact: true }).click();
  await page.getByRole("option", { name: "MIKAGE の開発" }).click();
  await expect.poll(() => pick().innerText()).toContain("注意");
  await choose("秘密");
  await box.getByRole("button", { name: "作成", exact: true }).click();
  await detail().getByRole("heading", { name: "検出の結果の扱い" }).waitFor();
  expect(lastSet("save").level).toBe("2");
  await detail().getByRole("button", { name: "詳細を閉じる" }).click();
});

it("プロジェクトの上限を決める", async () => {
  await go(`/${DEV}/settings`);
  const cap = page.getByRole("combobox", { name: "機密区分の上限" });
  await cap.waitFor();
  expect(await cap.locator("option").allInnerTexts()).toEqual(["なし", "注意まで", "秘密まで", "極秘まで"]);
  expect(await cap.inputValue()).toBe("2");
  await cap.selectOption({ label: "極秘まで" });
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(() => fake.project(DEV)!.maxLevel).toBe("3");
  await page.locator(".projectCard", { hasText: "極秘まで" }).waitFor();
  // 保存がすべて終わるまで（それまでは「保存していない変更あり」で、次のテストの移動を止める）
  await page.locator("#status", { hasText: "を保存" }).waitFor();
});

it("設定を出しているときにチケットのリンクを開くと、一覧に替わって詳細が出る", async () => {
  await go("/TKT-000131");
  await detail().getByRole("heading", { name: "ダッシュボードの地図" }).waitFor();
  expect(await bar().getByRole("button", { name: "一覧", exact: true }).getAttribute("aria-current")).toBe("page");
  await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/TKT-000131");
  await detail().getByRole("button", { name: "詳細を閉じる" }).click();
});

it("CSV に機密区分と情報の種類の列。ファイルの印は、行の中のいちばん高い区分", async () => {
  await go(`/${AI}/list`);
  await row("TKT-000143").waitFor();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
  expect(file.suggestedFilename()).toMatch(/^【極・技術】チケット_/);
  const lines = (await readFile(await file.path(), "utf8")).split("\n");
  expect(lines[0].trim()).toMatch(/機密区分,情報の種類$/);
  expect(lines.find((x) => x.startsWith("TKT-000143"))!.trim()).toMatch(/,極秘,技術情報$/);
  expect(lines.find((x) => x.startsWith("TKT-000141"))!.trim()).toMatch(/,注意,$/);
  expect(errors).toEqual([]);
});
