// 画面「チケット」: 窓口の見本（./tickets-fake.ts）につないだページで。
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TicketsFake, serveTickets } from "./tickets-fake";
import { inMenu, toView, viewName } from "./menu";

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
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${url}#tickets`);
  await bar().waitFor({ timeout: 30_000 });
});

afterAll(async () => {
  await browser?.close();
  server?.close();
});

describe("チケットの枠", () => {
  it("☰ メニューに今の画面と、未読の通知の数（ボタンとチケットの行）", async () => {
    expect(await viewName(page)).toBe("チケット");
    await expect.poll(() => page.locator("#mainMenu").innerText()).toMatch(/チケット\s*3/);
    expect(await inMenu(page, async () => [await page.getAttribute("#viewTickets", "aria-current"), await page.locator("#viewTickets .tabCount").innerText()])).toEqual(["page", "3"]);
  });

  it("画面とプロジェクトの切り替えはアドレスに", async () => {
    await bar().getByRole("button", { name: "かんばん" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/board");
    await bar().getByRole("button", { name: "プロジェクト", exact: true }).click();
    await page.getByRole("option", { name: "AI 管理" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/TP-AI000001/board");
  });

  it("ほかの画面から戻ると、元のアドレスに", async () => {
    await toView(page, "#viewDashboard");
    expect(new URL(page.url()).hash).not.toContain("tickets");
    await toView(page, "#viewTickets");
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/TP-AI000001/board");
  });

});

const row = (no: string) => page.locator(`.ticketRow[data-ticket="${no}"]`);
const detail = () => page.getByRole("complementary", { name: "詳細" });
const go = (name: string) => bar().getByRole("button", { name, exact: true }).click();
async function project(name: string) {
  await bar().getByRole("button", { name: "プロジェクト", exact: true }).click();
  await page.getByRole("option", { name }).click();
}
const said = (path: string) => fake.asked.filter((x) => x.path === path).map((x) => x.body);

describe("一覧", () => {
  it("未完了だけを、優先度の順に", async () => {
    await project("すべてのプロジェクト");
    await go("一覧");
    await row("TKT-000128").waitFor();
    expect(await page.locator(".ticketRow").first().getAttribute("data-ticket")).toBe("TKT-000128");
    expect(await page.getByRole("status", { name: "件数" }).innerText()).toBe("23 件");
    expect(await row("TKT-000098").count()).toBe(0);
  });

  it("条件の札と、左の欄", async () => {
    await page.getByRole("button", { name: "条件: 担当" }).click();
    await page.getByRole("option", { name: "担当なし" }).click();
    await page.keyboard.press("Escape");
    await expect.poll(() => page.getByRole("status", { name: "件数" }).innerText()).toBe("8 件");
    await page.getByRole("button", { name: "条件「担当」を解除" }).click();
    await page.getByRole("navigation", { name: "チケットの絞り込み" }).getByRole("button", { name: /^期限超過/ }).last().click();
    await expect.poll(() => page.locator(".ticketRow").allInnerTexts().then((x) => x.map((t) => t.match(/TKT-\d+/)![0]))).toEqual(["TKT-000117"]);
    expect(await row("TKT-000117").innerText()).toContain("2 日超過");
  });

  it("検索: 題名はその場で、内容とコメントは MIKAGE に聞く。番号と Enter で開く", async () => {
    const box = page.getByRole("searchbox", { name: "チケットの検索" });
    await box.fill("画素の列");
    await page.getByRole("button", { name: "条件を解除して検索" }).click();
    await row("TKT-000098").waitFor(); // 完了したものも出る
    await box.fill("桁数を広げる");
    await expect.poll(() => row("TKT-000128").innerText()).toContain("コメント: 桁数を広げる手順");
    await box.fill("tkt-121");
    await box.press("Enter");
    await detail().getByRole("heading", { name: "大きな NITF" }).waitFor();
    await page.getByRole("button", { name: "検索をクリア" }).click();
    await row("TKT-000128").waitFor();
  });

  it("検索しているあいだは、完了も出て「状態: すべて」。ほかのプロジェクトにあれば件数を出す", async () => {
    const box = page.getByRole("searchbox", { name: "チケットの検索" });
    const state = () => page.getByRole("button", { name: "条件: 状態" });
    await project("AI 管理");
    expect(await state().innerText()).toBe("状態: 未完了");
    await box.fill("画素の列");
    await page.getByRole("button", { name: "他のプロジェクトに 1 件" }).click();
    await row("TKT-000098").waitFor();
    expect(await state().innerText()).toBe("状態: すべて");
    await state().click();
    await page.getByRole("option", { name: "未完了", exact: true }).click(); // 選び直せば、そのとおりに
    await page.keyboard.press("Escape");
    await row("TKT-000098").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "条件を解除して検索" }).click();
    await row("TKT-000098").waitFor();
    // かんばんでも
    await go("かんばん");
    await project("AI 管理");
    await page.getByRole("button", { name: "他のプロジェクトに 1 件" }).click();
    await page.locator('.ticketCard[data-ticket="TKT-000098"]').waitFor();
    await go("一覧");
    await page.getByRole("button", { name: "検索をクリア" }).click();
    await expect.poll(() => state().innerText()).toBe("状態: 未完了");
    await row("TKT-000128").waitFor();
  });

  it("行の中で優先度と担当を変える。断られたら元に戻して理由を出す", async () => {
    await page.getByRole("navigation", { name: "チケットの絞り込み" }).getByRole("button", { name: /^すべて/ }).click();
    await row("TKT-000116").getByRole("button", { name: "低" }).click();
    await page.getByRole("option", { name: "高" }).click();
    await expect.poll(() => fake.find("TKT-000116").priority).toBe("HIGH");
    fake.refuse.save = "サーバーの保存に失敗［E305］";
    await row("TKT-000116").getByRole("button", { name: "高" }).click();
    await page.getByRole("option", { name: "緊急" }).click();
    await page.getByText("TKT-000116 の保存に失敗: サーバーの保存に失敗［E305］").waitFor();
    expect(await row("TKT-000116").innerText()).toContain("高");
  });

  it("CSV に、出している行を保存", async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
    const text = await readFile(await file.path(), "utf8");
    expect(text.split("\n")[0]).toContain("番号,プロジェクト,題名");
    expect(text).toContain("TKT-000128,MIKAGE の開発,観測記録の保存がサーバーで断られる,不具合,対応中");
  });
});

describe("詳細", () => {
  it("アドレスで開く。読んだら未読が消える", async () => {
    await page.evaluate(() => { location.hash = "#tickets/TKT-000128"; });
    await detail().getByRole("heading", { name: "観測記録の保存" }).waitFor();
    await detail().getByText("E305").first().waitFor();
    expect(await detail().getByText("監査ログ: 直前の 20 行").count()).toBe(1);
    await page.evaluate(() => { location.hash = "#tickets/TK-00000131"; });
    await detail().getByRole("heading", { name: "ダッシュボードの地図" }).waitFor();
    await expect.poll(() => fake.find("TKT-000131").unread).toBe(false);
    await expect.poll(() => row("TKT-000131").getByRole("img", { name: "未読" }).count()).toBe(0);
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets/TKT-000131");
  });

  it("次の状態へのボタン・属性・題名・内容", async () => {
    await detail().getByRole("button", { name: "対応中へ" }).click();
    await detail().getByText("状態を「受付済み」から「対応中」に変更").waitFor();
    await detail().getByLabel("期限").fill("2027-01-15");
    await detail().getByLabel("期限").blur();
    await expect.poll(() => fake.find("TKT-000131").due).toBe(Date.parse("2027-01-15T23:59:59+09:00"));
    // 日付を途中まで消して離れても、期限は消えない
    await detail().getByLabel("期限").focus();
    await page.keyboard.press("Backspace");
    await detail().getByLabel("期限").blur();
    await page.getByText("期限が入力途中。最後まで入力か消去").waitFor();
    expect(fake.find("TKT-000131").due).toBe(Date.parse("2027-01-15T23:59:59+09:00"));
    await detail().getByLabel("期限").fill("2027-01-15");
    await detail().getByLabel("期限").blur();
    await detail().getByLabel("ラベルを追加").fill("地図");
    await detail().getByLabel("ラベルを追加").press("Enter");
    await expect.poll(() => fake.find("TKT-000131").labels).toEqual(["地図"]);
    await detail().getByRole("button", { name: "題名を編集" }).click();
    await detail().getByLabel("題名").fill("地図の凡例が切れる");
    await detail().getByLabel("題名").press("Enter");
    await detail().getByRole("heading", { name: "地図の凡例が切れる" }).waitFor();
    await detail().getByRole("button", { name: "内容を編集" }).click();
    await detail().getByLabel("内容", { exact: true }).last().fill("幅 400 px のとき。\nTKT-000128 と同じ画面");
    await detail().getByRole("button", { name: "保存", exact: true }).click();
    await detail().getByRole("button", { name: "TKT-000128" }).waitFor();
  });

  it("コメント: @ で人を選び、Ctrl+Enter で送る。編集と削除", async () => {
    const box = detail().getByRole("textbox", { name: "コメント" });
    await box.fill("確認をお願いします @鈴");
    await page.getByRole("listbox", { name: "通知する相手" }).getByRole("option", { name: "鈴木" }).waitFor();
    await box.press("Enter");
    expect(await box.inputValue()).toBe("確認をお願いします @鈴木 ");
    await box.press("Control+Enter");
    await page.locator(".ticketComment", { hasText: "確認をお願いします" }).waitFor();
    const mine = page.locator(".ticketComment").last();
    expect(await box.inputValue()).toBe("");
    await mine.hover();
    await mine.getByRole("button", { name: "編集" }).click();
    await mine.getByLabel("コメントを編集").fill("確認済み");
    await mine.getByRole("button", { name: "保存" }).click();
    const edited = page.locator(".ticketComment", { hasText: "（編集済み）" });
    await edited.waitFor();
    await edited.hover();
    await edited.getByRole("button", { name: "削除" }).click();
    await edited.getByRole("button", { name: "削除を実行" }).click();
    await edited.waitFor({ state: "detached" });
  });

  it("添付: 選んだファイルを送り、画像はその場で表示", async () => {
    const png = Buffer.from(fake.one("TK-00000128").files[1].data, "base64");
    await detail().getByLabel("添付するファイル", { exact: true }).setInputFiles([{ name: "凡例.png", mimeType: "image/png", buffer: png }, { name: "空.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) }]);
    await page.getByText("空.txt: 空のファイルは添付不可").waitFor();
    await detail().getByRole("button", { name: /^凡例\.png \d/ }).click();
    await page.getByRole("dialog").getByRole("img", { name: "凡例.png" }).waitFor();
    await page.keyboard.press("Escape");
    await detail().getByRole("button", { name: "凡例.png を削除" }).click();
    await expect.poll(() => detail().locator(".fileChip").count()).toBe(0);
  });

  it("同じ項目を、ほかの人が先に直していたら選ぶ", async () => {
    fake.other("TK-00000131", { priority: "LOW" }, "suzuki");
    await detail().getByRole("region", { name: "属性" }).getByRole("button", { name: "高" }).click();
    await page.getByRole("option", { name: "緊急" }).click();
    const ask = page.getByRole("dialog");
    await ask.getByText("鈴木").waitFor();
    await ask.getByRole("button", { name: "自分の値で上書き" }).click();
    await expect.poll(() => fake.find("TKT-000131").priority).toBe("URGENT");
  });

  it("2 件のチケットが同時にぶつかっても、1 件ずつ選べる", async () => {
    const both = ["TK-00000128", "TK-00000131"];
    // 保存が届く直前に、ほかの人が直す（先に直すと、ページの読み直しが間に合うことがある）
    const first = new Set(both);
    await page.route("**/tickets/save", async (r) => {
      const { id } = r.request().postDataJSON() as { id: string };
      if (first.delete(id)) fake.other(id, { priority: "LOW" }, "suzuki");
      await r.continue();
    });
    await page.evaluate((ids) => {
      const { saveTicket } = (window as unknown as { __analysis: { tickets: { saveTicket: (id: string, set: object) => void } } }).__analysis.tickets;
      for (const id of ids) saveTicket(id, { priority: "HIGH" });
    }, both);
    // 出る順は、答えの届いた順
    const one = await page.getByRole("dialog").getByRole("heading", { name: /^TKT-/ }).innerText();
    const other = one.startsWith("TKT-000128") ? "TKT-000131" : "TKT-000128";
    const over = page.getByRole("dialog").getByRole("button", { name: "自分の値で上書き" });
    await over.click();
    await page.getByRole("dialog").getByRole("heading", { name: other }).waitFor();
    await over.click();
    await over.waitFor({ state: "detached" });
    await expect.poll(() => both.map((id) => fake.find(id).priority)).toEqual(["HIGH", "HIGH"]);
    await page.unroute("**/tickets/save");
  });

  it("コメントの送信だけに失敗したら、押し直しても添付は 1 つ", async () => {
    const box = detail().getByRole("textbox", { name: "コメント" });
    await detail().getByLabel("コメントに添付するファイル").setInputFiles({ name: "記録.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
    await box.fill("記録を付けた");
    fake.refuse.comment = "応答なし";
    await box.press("Control+Enter");
    await detail().getByText("コメントの送信に失敗: 応答なし").waitFor();
    // （前のテストの失敗の知らせが右下に残っていれば閉じる）
    await page.locator("#status button[aria-label='閉じる']").evaluateAll((l) => l.forEach((x) => (x as HTMLElement).click()));
    await detail().getByRole("button", { name: "送信" }).click();
    await page.locator(".ticketComment", { hasText: "記録を付けた" }).waitFor();
    expect(fake.asked.filter((x) => x.path === "attach" && x.body.name === "記録.txt")).toHaveLength(1);
    const ids = fake.asked.filter((x) => x.path === "comment" && x.body.body === "記録を付けた").map((x) => x.body.newId);
    expect([ids.length, new Set(ids).size]).toEqual([2, 1]);
  });

  it("壊れた「%」のアドレスでも止まらない", async () => {
    await page.evaluate(() => { location.hash = "#tickets/%E3%81"; });
    await page.evaluate(() => { location.hash = "#tickets/TKT-000131"; });
    await page.getByRole("article", { name: "チケット TKT-000131" }).waitFor();
    const other = await page.context().newPage();
    await other.goto(`${url}#tickets/%`);
    await other.locator(".ticketRow").first().waitFor();
    await other.close();
  });

  it("ウォッチと、自分も同じ", async () => {
    await page.evaluate(() => { location.hash = "#tickets/TKT-000128"; });
    await detail().getByRole("button", { name: "自分も同じ" }).click();
    await detail().getByText("同じ報告: 4 人").waitFor();
    await detail().getByRole("button", { name: /^ウォッチ中/ }).click();
    await detail().getByRole("button", { name: /^ウォッチ 1/ }).waitFor();
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets");
  });

  it("詳細を開いたまま、かんばんのアドレスに変えると、詳細を閉じてかんばんに", async () => {
    await page.evaluate(() => { location.hash = "#tickets/TKT-000128"; });
    await detail().getByRole("button", { name: "詳細を閉じる" }).waitFor();
    await page.evaluate(() => { location.hash = "#tickets/board"; });
    await expect.poll(() => detail().count()).toBe(0);
    expect(new URL(page.url()).hash).toBe("#tickets/board");
    await page.evaluate(() => { location.hash = "#tickets/list"; });
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets");
  });

  it("アドレスを変えた直後に前のチケットの動きが重なっても、アドレスのチケットを開く", async () => {
    await page.evaluate(() => { location.hash = "#tickets/TKT-000128"; });
    await page.getByRole("article", { name: "チケット TKT-000128" }).waitFor();
    // hashchange が届く前に、前のチケットを閉じる（アドレスを書く）
    await page.evaluate(() => {
      location.hash = "#tickets/TKT-000131";
      (window as unknown as { __analysis: { tickets: { closeTicket: () => void } } }).__analysis.tickets.closeTicket();
    });
    await page.getByRole("article", { name: "チケット TKT-000131" }).waitFor();
    expect(new URL(page.url()).hash).toBe("#tickets/TKT-000131");
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
    await expect.poll(() => new URL(page.url()).hash).toBe("#tickets");
  });

  it("幅が狭くても、一覧に題名が残り、上の帯は 1 段", async () => {
    const title = () => page.locator(".ticketRow").first().getByRole("cell").nth(1);
    await page.evaluate(() => { location.hash = "#tickets/TKT-000128"; });
    await detail().getByRole("button", { name: "詳細を閉じる" }).waitFor();
    await page.setViewportSize({ width: 1180, height: 720 });
    await expect.poll(async () => (await page.getByRole("columnheader", { name: "担当" }).count())).toBe(0);
    expect((await page.getByRole("columnheader", { name: "題名" }).boundingBox())!.width).toBeGreaterThan(160);
    expect(await title().innerText()).toMatch(/TKT-\d+/); // 番号は題名の下
    const height = async (name: string) => (await bar().getByRole("button", { name, exact: true }).boundingBox())!.y;
    expect(Math.abs(await height("新規チケット") - await height("一覧"))).toBeLessThan(8);
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.getByRole("columnheader", { name: "担当" }).waitFor();
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
  });
});

describe("登録", () => {
  it("近いチケットを出す。作るとその詳細が開く", async () => {
    await bar().getByRole("button", { name: "新規チケット" }).click();
    const box = page.getByRole("dialog");
    expect(await box.getByRole("button", { name: "作成", exact: true }).isDisabled()).toBe(true);
    await box.getByLabel("題名").fill("観測記録の保存に時間がかかる");
    await box.getByRole("region", { name: "近いチケット" }).getByText("TKT-000128").waitFor();
    await box.getByRole("radio", { name: "要望" }).click();
    await box.getByLabel("内容").fill("10 秒ほど");
    await box.getByRole("button", { name: "担当" }).click();
    await page.getByRole("option", { name: "田中" }).click();
    await box.getByLabel("添付するファイル").setInputFiles({ name: "時間.txt", mimeType: "text/plain", buffer: Buffer.from("10 s") });
    await box.getByRole("button", { name: "作成", exact: true }).click();
    await detail().getByRole("heading", { name: "観測記録の保存に時間がかかる" }).waitFor();
    await detail().locator(".fileChip", { hasText: "時間.txt" }).waitFor();
    const made = fake.find("TKT-000147");
    expect([made.kind, made.assignee, made.project]).toEqual(["DK2", "tanaka", "TP-DEV00001"]);
  });

  it("閉じても書きかけは残る。断られたら窓のまま理由を出す", async () => {
    await bar().getByRole("button", { name: "新規チケット" }).click();
    const box = page.getByRole("dialog");
    await box.getByLabel("題名").fill("書きかけ");
    await page.keyboard.press("Escape");
    await box.waitFor({ state: "detached" });
    await bar().getByRole("button", { name: "新規チケット" }).click();
    expect(await box.getByLabel("題名").inputValue()).toBe("書きかけ");
    fake.refuse.save = "入力が必要: 部品";
    await box.getByRole("button", { name: "作成", exact: true }).click();
    await box.getByText("入力が必要: 部品").waitFor();
    // 打ちかけの日付があるうちは作らない
    await box.getByLabel("期限").focus();
    await page.keyboard.type("1");
    await box.getByRole("button", { name: "作成", exact: true }).click();
    await box.getByText("期限が入力途中。最後まで入力か消去").waitFor();
    await box.getByRole("button", { name: "最初から入力" }).click();
    expect(await box.getByLabel("題名").inputValue()).toBe("");
    await page.keyboard.press("Escape");
    await box.waitFor({ state: "detached" });
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
  });
});

describe("続けて作成とテンプレート", () => {
  const box = () => page.getByRole("dialog");

  it("「続けて作成」は、外すまで続く", async () => {
    await bar().getByRole("button", { name: "新規チケット" }).click();
    await box().getByLabel("続けて作成").click();
    for (const title of ["続けて 1", "続けて 2", "続けて 3"]) {
      await box().getByLabel("題名").fill(title);
      await box().getByRole("button", { name: "作成", exact: true }).click();
      await expect.poll(() => box().getByLabel("題名").inputValue()).toBe("");
      expect(await box().getByLabel("続けて作成").isChecked()).toBe(true);
    }
    expect([...fake.rows.values()].filter((r) => r.title.startsWith("続けて "))).toHaveLength(3);
    await page.keyboard.press("Escape");
    await box().waitFor({ state: "detached" });
  });

  it("テンプレートの部品が設定から消えていれば、入れない", async () => {
    await page.evaluate(() => {
      const { home } = (window as unknown as { __analysis: { tickets: { home: { value: any } } } }).__analysis.tickets;
      const row = { id: "TS-GONE0001", project: "TP-DEV00001", type: "TEMPLATE", name: "昔の点検", owner: "sato", shared: false, active: true, ranAt: null, order: 99, revision: 1 };
      home.value = { ...home.value, settings: [...home.value.settings, { ...row, body: { set: { part: "DP999", priority: "HIGH" } } }] };
    });
    await bar().getByRole("button", { name: "新規チケット" }).click();
    await box().getByRole("button", { name: "テンプレート" }).click();
    await page.getByRole("option", { name: "昔の点検" }).click();
    await box().getByLabel("題名").fill("年末の点検");
    await box().getByRole("button", { name: "作成", exact: true }).click();
    await box().waitFor({ state: "detached" });
    const made = [...fake.rows.values()].find((r) => r.title === "年末の点検")!;
    expect([made.part, made.priority]).toEqual(["", "HIGH"]);
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
  });
});

describe("文章から仮入力", () => {
  const box = () => page.getByRole("dialog");
  const yellow = (name: string) => box().getByLabel(name, { exact: true }).first().evaluate((x) => getComputedStyle(x).backgroundColor !== getComputedStyle(x.closest("[role=dialog]")!).backgroundColor && Boolean(x.closest("[class*=facc15]")));
  const due = Math.floor((Date.now() + 9 * 3600_000) / 86400_000) * 86400_000 - 9 * 3600_000 + 3 * 86400_000;
  const day = new Date(due + 9 * 3600_000).toISOString().slice(0, 10);
  const words = (more: Record<string, string> = {}) => ({
    set: { title: "昨日から保存を押すと E305 が出ます", body: "昨日から保存を押すと E305 が出ます。急ぎでお願いします。", part: "DP1", priority: "HIGH", due: day, errorCode: "E305", ...more },
    read: [{ field: "title", words: "最初の文" }, { field: "body", words: "" }, { field: "part", words: "観測記録" }, { field: "priority", words: "急ぎ" }, { field: "due", words: "あさって" }, { field: "errorCode", words: "E305" }, ...Object.keys(more).map((field) => ({ field, words: "エラー" }))],
    dropped: ["お疲れ様です。佐藤です。"], notes: [],
  });

  it("貼った文章から空の欄に入れ、生成 AI の種類と題名に差し替える。直した欄は黄色でなくなる", async () => {
    fake.drafts = { "E305 が出ます": { words: words(), ai: { kind: "質問", title: "観測記録の保存で E305" } } };
    await bar().getByRole("button", { name: "新規チケット" }).click();
    await box().getByRole("button", { name: "文章から仮入力" }).click();
    await expect.poll(() => said("ticket-draft").at(-1)).toMatchObject({ prime: true, kinds: ["不具合", "要望", "質問", "作業", "変更"] });
    await box().getByLabel("元の文章").fill("お疲れ様です。佐藤です。\n昨日から保存を押すと E305 が出ます。急ぎでお願いします。");
    await box().getByRole("button", { name: "仮入力", exact: true }).click();
    await expect.poll(() => box().getByLabel("題名").inputValue()).toBe("観測記録の保存で E305");
    expect(await box().getByLabel("内容").inputValue()).toBe("昨日から保存を押すと E305 が出ます。急ぎでお願いします。");
    expect(await box().getByRole("radio", { name: "質問" }).getAttribute("aria-checked")).toBe("true");
    const read = await box().getByRole("region", { name: "読み取り" }).innerText();
    for (const x of ["種類: 質問（生成 AI）", "題名（生成 AI）", "部品: 観測記録", "優先度: 高（「急ぎ」）", "（「あさって」）", "エラー: E305", "内容から除いた文: お疲れ様です。佐藤です。"]) expect(read).toContain(x);
    expect(await box().getByLabel("期限").inputValue()).toBe(day);
    await box().getByRole("region", { name: "近いチケット" }).getByText("TKT-000128").waitFor(); // 同じエラー
    expect([await yellow("題名"), await yellow("内容"), await yellow("優先度"), await yellow("担当")]).toEqual([true, true, true, false]);
    await box().getByRole("radio", { name: "不具合" }).click();
    await box().getByLabel("題名").fill("観測記録の保存で E305 が出る");
    expect([await yellow("題名"), await yellow("内容")]).toEqual([false, true]);
    await box().getByRole("button", { name: "作成", exact: true }).click();
    await detail().getByRole("heading", { name: "観測記録の保存で E305 が出る" }).waitFor();
    expect(said("save").at(-1).set).toMatchObject({ kind: "DK1", part: "DP1", priority: "HIGH", due: due + 86400_000 - 1000, errorCode: "E305" });
    expect(JSON.stringify(said("save").at(-1))).not.toContain("佐藤"); // もとの文章は送らない
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
  });

  it("入力済みの欄は変えない。生成 AI が答えなければ言葉の手がかりのまま。元に戻すと黄色の欄だけ空に", async () => {
    fake.drafts = { "E305 が出ます": { words: words({ kind: "DK1" }), ai: "生成 AI はほかの処理中" } };
    await bar().getByRole("button", { name: "新規チケット" }).click();
    await box().getByLabel("題名").fill("自分の題名");
    await box().getByLabel("元の文章").fill("昨日から保存を押すと E305 が出ます。");
    await box().getByLabel("元の文章").press("Control+Enter");
    await box().getByText("生成 AI からは回答なし（生成 AI はほかの処理中）。言葉の手がかりのみで仮入力").waitFor();
    expect(said("ticket-draft").at(-1)).toMatchObject({ title: false }); // 題名は入力済み
    expect(await box().getByLabel("題名").inputValue()).toBe("自分の題名");
    expect(await box().getByRole("region", { name: "読み取り" }).innerText()).toContain("題名（入力済みのまま）");
    await box().getByRole("button", { name: "元に戻す" }).click();
    // （期限の欄は、値が変わった次の描画で文字を直す）
    await expect.poll(async () => [await box().getByLabel("題名").inputValue(), await box().getByLabel("内容").inputValue(), await box().getByLabel("期限").inputValue()]).toEqual(["自分の題名", "", ""]);
    expect(await box().getByLabel("元の文章").inputValue()).toBe("昨日から保存を押すと E305 が出ます。");
    // 閉じても、貼った文章は書きかけとして残る（ブラウザには残さない）
    await box().getByLabel("題名").fill("");
    await box().getByRole("button", { name: "閉じる", exact: true }).click();
    await bar().getByRole("button", { name: "新規チケット" }).click();
    expect(await box().getByLabel("元の文章").inputValue()).toBe("昨日から保存を押すと E305 が出ます。");
    expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain("昨日から");
    await box().getByRole("button", { name: "最初から入力" }).click();
    await box().getByTitle("折りたたむ").click();
    await box().getByRole("button", { name: "閉じる", exact: true }).click();
  });
});

describe("かんばん", () => {
  const card = (no: string) => page.locator(`.ticketCard[data-ticket="${no}"]`);
  const lane = (name: string) => page.getByRole("list", { name, exact: true });
  async function drag(no: string, to: string, dy: number) {
    const a = (await card(no).boundingBox())!;
    const b = (await lane(to).boundingBox())!;
    await page.mouse.move(a.x + 40, a.y + 14);
    await page.mouse.down();
    await page.mouse.move(a.x + 60, a.y + 30, { steps: 3 });
    await page.mouse.move(b.x + 60, b.y + dy, { steps: 6 });
  }

  it("列は状態。完了も出る。上限に達した列は「1 / 上限 1」", async () => {
    await project("AI 管理");
    await go("かんばん");
    expect(await page.locator(".boardLane").evaluateAll((x) => x.map((e) => e.getAttribute("aria-label")))).toEqual(["候補", "データ準備", "学習中", "評価", "公開", "中止"]);
    await page.getByText("1 / 上限 1").waitFor();
    expect(await lane("公開").locator(".ticketCard").count()).toBe(2);
  });

  it("ドラッグで状態と順が変わる", async () => {
    await drag("TKT-000125", "データ準備", 10);
    await page.mouse.up();
    await expect.poll(() => fake.find("TKT-000125").state).toBe("AS2");
    await expect.poll(() => lane("データ準備").locator(".ticketCard").evaluateAll((x) => x.map((e) => (e as HTMLElement).dataset.ticket))).toEqual(["TKT-000125", "TKT-000136"]);
    expect(fake.find("TKT-000125").rank).toBeLessThan(fake.find("TKT-000136").rank);
    // ドラッグの終わりでは開かない。押すと開く
    expect(await detail().count()).toBe(0);
    await card("TKT-000125").click();
    await detail().getByRole("heading", { name: "建物の抽出" }).waitFor();
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
  });

  it("カードの端から一息に引いても移る。離したあとのマウスには付いてこない", async () => {
    const saves = said("save").length;
    const a = (await card("TKT-000145").boundingBox())!;
    const to = (await lane("データ準備").boundingBox())!;
    await page.mouse.move(a.x + a.width - 6, a.y + 14);
    await page.mouse.down();
    await page.mouse.move(to.x + 60, to.y + 3); // 列のカードのない所
    await page.mouse.up();
    await expect.poll(() => fake.find("TKT-000145").state).toBe("AS2");
    expect(said("save").length).toBe(saves + 1);
    const other = (await card("TKT-000125").boundingBox())!;
    await page.mouse.move(other.x + 40, other.y + 14, { steps: 4 });
    await page.mouse.move(other.x + 60, other.y + 24, { steps: 4 });
    expect(await page.locator(".ticketGhost").count()).toBe(0);
    await card("TKT-000145").focus();
    await page.keyboard.press("Alt+ArrowLeft");
    await expect.poll(() => fake.find("TKT-000145").state).toBe("AS1");
  });

  it("「進める順番」で進めない列には置けない", async () => {
    fake.home.settings.push({ id: "TS-FLOW", project: "TP-AI000001", type: "FLOW", name: "", owner: "sato", shared: false, active: true, body: { moves: { AS1: ["AS2"] } }, ranAt: null, order: 0, revision: 1 });
    await page.getByRole("button", { name: "最新を取得" }).click();
    await expect.poll(() => said("home").length).toBeGreaterThan(1);
    await page.waitForTimeout(200);
    const saves = said("save").length;
    await drag("TKT-000145", "公開", 60);
    await page.getByText("「候補」から「公開」へは移動不可").first().waitFor();
    await page.mouse.up();
    expect(said("save").length).toBe(saves);
    expect(fake.find("TKT-000145").state).toBe("AS1");
  });

  it("キー: Alt と右で隣の列へ", async () => {
    await card("TKT-000145").focus();
    await page.keyboard.press("Alt+ArrowRight");
    await expect.poll(() => fake.find("TKT-000145").state).toBe("AS2");
  });

  it("担当で段に分け、別の段に置くと担当が変わる", async () => {
    await page.getByRole("button", { name: "段の分け方" }).click();
    await page.getByRole("option", { name: "担当" }).click();
    const to = page.locator('.boardLane[data-lane="AS2"][data-group="tanaka"]');
    await to.waitFor();
    const a = (await card("TKT-000145").boundingBox())!;
    await page.mouse.move(a.x + 40, a.y + 14);
    await page.mouse.down();
    await page.mouse.move(a.x + 40, a.y - 10, { steps: 3 });
    const b = (await to.boundingBox())!;
    await page.mouse.move(b.x + 60, b.y + 12, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => fake.find("TKT-000145").assignee).toBe("tanaka");
  });
});

describe("通知", () => {
  it("ウォッチしていないチケットの知らせも、開くと既読になる", async () => {
    const r = [...fake.rows.values()].find((x) => !x.watching && !x.unread && x.stateClass !== "DONE")!;
    fake.notices.unshift({ id: "NEW-1", ticket: r.id, no: r.no, title: r.title, project: r.project, kind: "CREATE", by: "suzuki", at: fake.now(), text: "新しいチケット", unread: true },
      { id: "RULE-1", ticket: r.id, no: r.no, title: r.title, project: r.project, kind: "RULE", by: "", at: fake.now(), text: "確認の依頼", unread: true });
    await bar().getByRole("button", { name: /^通知/ }).click();
    await page.reload(); // （開いた「通知」のまま、読み直す）
    await page.getByRole("button", { name: /確認の依頼/ }).getByText("通知", { exact: true }).waitFor();
    await page.getByRole("button", { name: /確認の依頼/ }).click();
    await expect.poll(() => fake.asked.filter((x) => x.path === "read").at(-1)?.body).toEqual({ ticket: r.id, told: true });
    await expect.poll(() => page.getByRole("button", { name: /確認の依頼/ }).getByRole("img", { name: "未読" }).count()).toBe(0);
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
    await bar().getByRole("button", { name: /^通知/ }).click();
  });

  it("押すとチケットが開き、すべて既読にすると数が消える", async () => {
    await bar().getByRole("button", { name: /^通知/ }).click();
    await page.getByRole("button", { name: /ArcGIS Server の証明書/ }).first().click();
    await detail().getByRole("heading", { name: "ArcGIS Server の証明書" }).waitFor();
    await page.getByRole("button", { name: "すべて既読" }).click();
    await expect.poll(() => page.locator("#mainMenu").innerText()).toBe("チケット");
    await detail().getByRole("button", { name: "詳細を閉じる" }).click();
  });
});

describe("プロジェクトの設定", () => {
  const form = () => page.getByRole("region", { name: /の設定$/ });

  it("テンプレートから作る", async () => {
    await go("設定");
    await page.getByRole("button", { name: "新しいプロジェクト" }).click();
    const box = page.getByRole("dialog");
    await box.getByLabel("プロジェクトの名前").fill("訓練");
    await box.getByRole("radio", { name: /^業務管理/ }).click();
    await box.getByRole("button", { name: "作成", exact: true }).click();
    await form().getByRole("heading", { name: "訓練の設定" }).waitFor();
    expect(await form().getByLabel("状態の名前").evaluateAll((x) => x.map((e) => (e as HTMLInputElement).value))).toEqual(["依頼", "作業中", "上長確認", "完了", "取りやめ"]);
  });

  it("作れる人のチーム・状態の追加と並べ替えをまとめて保存", async () => {
    await form().getByRole("radiogroup", { name: "チケットを作成できる人" }).getByLabel("選択したチーム").click();
    await form().getByText("「チケットを作成できる人」のチームを選択").waitFor();
    await form().getByRole("button", { name: "チーム", exact: true }).click();
    await page.getByRole("option", { name: "解析班 ▸ 解析 1 班" }).click();
    await page.keyboard.press("Escape");
    await form().getByRole("button", { name: "状態", exact: true }).click();
    await page.keyboard.type("先方待ち");
    await form().getByLabel("先方待ち の目標の時間").selectOption("stop");
    await form().getByRole("button", { name: "先方待ち を並べ替え" }).press("ArrowUp");
    await form().getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("プロジェクト「訓練」を保存").waitFor();
    const p = fake.home.projects.at(-1)!;
    expect([p.createAll, p.createTeams]).toEqual([false, ["TEAM-0002"]]);
    expect(fake.home.options.filter((o) => o.project === p.id && o.type === "STATE").map((o) => [o.name, o.stateClass, o.pauses])).toEqual([
      ["依頼", "TODO", false], ["作業中", "DOING", false], ["先方待ち", "DOING", true], ["上長確認", "DOING", false], ["完了", "DONE", false], ["取りやめ", "DONE", false]].map((x, i) => (i === 3 ? [x[0], x[1], fake.home.templates[1].options[2].pauses] : x)));
  });

  it("状態を消すと、チケットは選んだ状態へ", async () => {
    await page.getByRole("navigation", { name: "プロジェクト" }).getByRole("button", { name: /^業務管理/ }).click();
    await form().getByRole("button", { name: "状態「上長確認」を削除" }).click();
    await page.getByRole("dialog").getByLabel("移動先の状態").selectOption({ label: "作業中" });
    await page.getByRole("dialog").getByRole("button", { name: "削除", exact: true }).click();
    await form().getByText("保存すると移動: 「上長確認」のチケット → 「作業中」").waitFor();
    await form().getByRole("button", { name: "保存", exact: true }).click();
    await page.getByText("プロジェクト「業務管理」を保存").waitFor();
    expect(fake.find("TKT-000137").state).toBe("WS2");
  });

  it("保存していない変更があれば、離れる前に聞く", async () => {
    await form().getByLabel("プロジェクトの名前").fill("別の名前");
    await go("一覧");
    const ask = page.getByRole("dialog");
    await ask.getByText("未保存の変更あり").waitFor();
    await ask.getByRole("button", { name: "取消" }).click();
    expect(await form().getByLabel("プロジェクトの名前").inputValue()).toBe("別の名前");
    await go("一覧");
    await ask.getByRole("button", { name: "破棄" }).click();
    await row("TKT-000138").waitFor();
  });

  it("終了したプロジェクトは、すべてのプロジェクトに出ない。再開できる", async () => {
    await go("設定");
    await page.getByRole("navigation", { name: "プロジェクト" }).getByRole("button", { name: /^業務管理/ }).click();
    await form().getByRole("button", { name: "プロジェクトを終了" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "終了", exact: true }).click();
    await page.getByRole("button", { name: "終了したプロジェクト 1" }).waitFor();
    await project("すべてのプロジェクト");
    await go("一覧");
    await row("TKT-000128").waitFor();
    expect(await row("TKT-000138").count()).toBe(0);
    await go("設定");
    await page.getByRole("button", { name: "終了したプロジェクト 1" }).click();
    await page.getByRole("navigation", { name: "プロジェクト" }).getByRole("button", { name: /^業務管理/ }).click();
    await form().getByRole("button", { name: "プロジェクトを再開" }).click();
    await page.getByRole("button", { name: "終了したプロジェクト 1" }).waitFor({ state: "detached" });
  });

  it("管理者でなければ見るだけ", async () => {
    await go("設定");
    await page.getByRole("navigation", { name: "プロジェクト" }).getByRole("button", { name: /^AI 管理/ }).click();
    await form().getByText("設定の変更は管理者のみ可能（管理者: 鈴木）").waitFor();
    expect(await form().getByRole("button", { name: "保存", exact: true }).count()).toBe(0);
    expect(await form().getByLabel("プロジェクトの名前").isDisabled()).toBe(true);
  });
});

describe("表が読めないとき", () => {
  it("タブの中に理由と「もう一度」。ほかの画面は動く", async () => {
    const other = await page.context().newPage();
    const why = "チケット管理の表の取得に失敗（管理者に連絡）";
    fake.refuse.home = why;
    await other.goto(`${url}#tickets`);
    await other.getByText(why).waitFor();
    await toView(other, "#viewSql");
    await expect.poll(() => viewName(other)).toBe("SQL・地図");
    // 戻ると読み直す。まだ読めなければ、同じ理由
    fake.refuse.home = why;
    await toView(other, "#viewTickets");
    await expect.poll(() => fake.refuse.home).toBeUndefined();
    await other.getByText(why).waitFor();
    await other.getByRole("button", { name: "再試行" }).click();
    await other.getByRole("toolbar", { name: "チケット" }).waitFor();
    await other.close();
  });

  it("ページの誤りなし", () => expect(errors).toEqual([]));
});
