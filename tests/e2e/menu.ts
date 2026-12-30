// 上の欄の ☰ メニュー（src/app/MainMenu.tsx）の開け閉めと、画面の切り替え。
import type { Page } from "playwright";

export type ViewId = "#viewGraph" | "#viewSql" | "#viewFeed" | "#viewDashboard" | "#viewEtl" | "#viewLogs" | "#viewTickets" | "#viewKnowledge" | "#viewManage";

/** メニューを開いて読み、閉じる。 */
export async function inMenu<T>(page: Page, read: () => Promise<T>): Promise<T> {
  await page.click("#mainMenu");
  await page.waitForSelector("#views");
  const got = await read();
  await page.keyboard.press("Escape");
  await page.waitForSelector("#views", { state: "detached" });
  return got;
}

/** メニューから画面を選ぶ。 */
export async function toView(page: Page, id: ViewId): Promise<void> {
  await page.click("#mainMenu");
  await page.click(id);
  await page.waitForSelector("#views", { state: "detached" });
}

/** メニューの「このツールについて」を開く。 */
export async function openAbout(page: Page): Promise<void> {
  await page.click("#mainMenu");
  await page.click("#btnAbout");
}

/** 今の画面の名前（☰ の横）。 */
export const viewName = (page: Page): Promise<string> => page.locator("#viewName").innerText();
/** 通信の道のサーバーごとの行（メニューの下の 1 行の title）。 */
export const signTitle = (page: Page): Promise<string> => inMenu(page, async () => (await page.getAttribute("#signState", "title")) ?? "");
