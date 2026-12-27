// タブ「チケット」: 窓口の見本（./tickets-fake.ts）につないだページで。
import type { Server } from "node:http";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TicketsFake, serveTickets } from "./tickets-fake";

let browser: Browser;
let server: Server;
let page: Page;
let url = "";
const fake = new TicketsFake();
const errors: string[] = [];

const bar = () => page.getByRole("toolbar", { name: "チケット" });

beforeAll(async () => {
  ({ url, server } = await serveTickets(fake));
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true })).newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${url}#tickets`);
  await bar().waitFor({ timeout: 30_000 });
});

afterAll(async () => {
  await browser?.close();
  server?.close();
});

describe("チケットの枠", () => {
  it("タブと、未読の通知の数", async () => {
    const tab = page.getByRole("tab", { name: "チケット" });
    expect(await tab.getAttribute("data-state")).toBe("active");
    await expect.poll(() => tab.innerText()).toMatch(/チケット\s*3/);
  });

  it("画面とプロジェクトの切り替えはアドレスに", async () => {
    await bar().getByRole("button", { name: "かんばん" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/board");
    await bar().getByRole("button", { name: "プロジェクト", exact: true }).click();
    await page.getByRole("option", { name: "AI 管理" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/TP-AI000001/board");
  });

  it("ほかの画面から戻ると、元のアドレスに", async () => {
    await page.getByRole("tab", { name: "ダッシュボード" }).click();
    expect(new URL(page.url()).hash).not.toContain("tickets");
    await page.getByRole("tab", { name: "チケット" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/TP-AI000001/board");
  });

  it("ページの誤りなし", () => expect(errors).toEqual([]));
});
