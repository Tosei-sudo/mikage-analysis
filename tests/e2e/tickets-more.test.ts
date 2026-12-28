// タブ「チケット」の詳細の続き（承認・サブチケット・つながり・作業時間・依頼文）・まとめて編集・保存した検索・設定の続きのタブ: 窓口の見本（./tickets-fake-more.ts）につないだページで。
import type { Server } from "node:http";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TicketsFake, serveTickets } from "./tickets-fake";
import { withMore } from "./tickets-fake-more";

const DEV = "TP-DEV00001";
let browser: Browser;
let server: Server;
let page: Page;
let url = "";
const fake = withMore(new TicketsFake());
const errors: string[] = [];

const at = (no: number) => fake.find(`TKT-${String(no).padStart(6, "0")}`);
const whole = (no: number) => fake.one(at(no).id);
const last = (path: string) => fake.asked.filter((x) => x.path === path).at(-1)?.body;
const setting = (type: string, name = "") => fake.home.settings.find((s) => s.project === DEV && s.type === type && (!name || s.name === name));
const article = (no: number) => page.getByRole("article", { name: `チケット ${at(no).no}` });
const part = (no: number, name: string) => article(no).getByRole("region", { name, exact: true });
const box = () => page.getByRole("dialog");
const choose = async (from: Locator, name: string | RegExp) => {
  await from.click();
  await page.getByRole("option", { name }).click();
};
const open = async (no: number) => {
  await page.goto(`${url}#tickets/${at(no).no}`);
  await article(no).waitFor();
};

beforeAll(async () => {
  ({ url, server } = await serveTickets(fake));
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] })).newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${url}#tickets/${DEV}/list`);
  await page.locator(".ticketRow").first().waitFor({ timeout: 30_000 });
});

afterAll(async () => {
  await browser?.close();
  server?.close();
});

describe("詳細の続き", () => {
  it("計画と見積もり、独自の項目を詳細で変える", async () => {
    await open(131);
    const facts = article(131).getByRole("region", { name: "属性" });
    await choose(facts.getByRole("button", { name: "1 月前半" }), /1 月後半/);
    await expect.poll(() => at(131).sprint).toBe("TN-00000003");
    await facts.getByLabel("見積もり（時間）").fill("6.5");
    await facts.getByLabel("見積もり（時間）").press("Enter");
    await expect.poll(() => at(131).estimate).toBe(6.5);
    await facts.getByLabel("環境").selectOption("検証");
    await expect.poll(() => at(131).custom).toEqual({ F3: "検証" });
  });

  it("サブチケット: 題名だけで続けて足し、完了の数が出る", async () => {
    await open(127);
    const sub = part(127, "サブチケット");
    await sub.getByText("2 / 4 完了").waitFor();
    await sub.getByRole("button", { name: "サブチケットを追加" }).click();
    for (const t of ["試しに撮る", "結果を見る"]) {
      await sub.getByLabel("サブチケットの題名").fill(t);
      await sub.getByLabel("サブチケットの題名").press("Enter");
      await sub.getByRole("listitem").filter({ hasText: t }).waitFor();
    }
    await sub.getByText("2 / 6 完了").waitFor();
    expect([...fake.rows.values()].filter((r) => r.parent === at(127).id).length).toBe(6);
  });

  it("つながり: 先に終わらせるチケットは、相手から自分への向きで残る。外せる", async () => {
    await article(127).getByRole("button", { name: "つながり", exact: true }).click();
    const links = part(127, "つながり");
    await links.getByLabel("つながりの種類").selectOption("before");
    await links.getByLabel("つなぐチケット").fill("証明書");
    await links.getByLabel("つなぐチケット").press("Enter");
    await links.getByRole("listitem").filter({ hasText: "ArcGIS Server の証明書の更新" }).waitFor();
    expect(last("link")).toMatchObject({ ticket: at(117).id, to: at(127).id, type: "BLOCKS" });
    await links.getByText("先のチケットが未完了").waitFor();
    await links.getByRole("button", { name: "TKT-000117 とのつながりを外す" }).click();
    await expect.poll(() => whole(127).links.length).toBe(0);
  });

  it("作業時間: 時間:分でも記録でき、自分の記録は消せる", async () => {
    await open(128);
    const work = part(128, "作業時間");
    await work.getByText("1.5 / 3 時間").waitFor();
    expect(await work.getByRole("button", { name: "この記録を削除" }).count()).toBe(2);
    await work.getByRole("button", { name: "作業時間を記録" }).click();
    await work.getByLabel("時間", { exact: true }).fill("1:15");
    await work.getByLabel("したこと").fill("列の桁数を確認");
    await work.getByRole("button", { name: "記録", exact: true }).click();
    await work.getByText("2.75 / 3 時間").waitFor();
    expect(last("work")).toMatchObject({ ticket: at(128).id, hours: 1.25, note: "列の桁数を確認" });
    await work.getByRole("listitem").filter({ hasText: "列の桁数を確認" }).getByRole("button", { name: "この記録を削除" }).click();
    await work.getByText("1.5 / 3 時間").waitFor();
  });

  it("修正の依頼文をコピー", async () => {
    await article(128).getByRole("button", { name: "チケットの操作" }).click();
    await page.getByRole("menuitem", { name: "修正の依頼文をコピー" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^# TKT-000128 観測記録の保存がサーバーで断られる[\s\S]*2 点で入力して/);
  });

  it("履歴: 自動化が動いたことは、きっかけと自動化の名前で出る（人の操作にしない）", async () => {
    const change = (id: string, note: string, changes: { field: string; label: string; from: string; to: string }[]) => void whole(131).changes.push({ id, action: "AUTO", actor: "sato", at: Date.now(), note, changes });
    change("TH-90000101", "自動化: 判読が済んだら確認へ", [{ field: "data", label: "判読済み", from: "", to: "IMG-20261227-0412" }, { field: "state", label: "状態", from: "対応中", to: "確認待ち" }]);
    change("TH-90000102", "自動化: 承認で進める。「承認で進める」の状態の変更は中止: 修正バージョンが必須", []);
    await open(131);
    const story = part(131, "コメントと履歴");
    await story.getByText("判読済み「IMG-20261227-0412」、状態を「対応中」から「確認待ち」に変更（自動化: 判読が済んだら確認へ）").waitFor();
    await story.getByText("自動化: 承認で進める。「承認で進める」の状態の変更は中止: 修正バージョンが必須").waitFor();
  });

  it("承認: 差し戻しは理由が必須。もう一度申請して承認する", async () => {
    await open(124);
    const okay = part(124, "承認");
    await okay.getByText("承認待ち（0 / 2 人）").waitFor();
    await okay.getByText("移す日は 1/6 の夜").waitFor();
    await okay.getByRole("button", { name: "差し戻し…" }).click();
    expect(await okay.getByRole("button", { name: "差し戻し", exact: true }).isDisabled()).toBe(true);
    await okay.getByLabel("差し戻す理由").fill("戻し方を書いてから");
    await okay.getByRole("button", { name: "差し戻し", exact: true }).click();
    await okay.getByRole("button", { name: "もう一度申請…" }).waitFor();
    expect(at(124).approval).toBe("RETURNED");
    await okay.getByText("戻し方を書いてから").waitFor();
    fake.user = "tanaka"; // 申請は田中が
    fake.more.approval(fake, { ticket: at(124).id, action: "request", note: "戻し方を追記" }, new URLSearchParams());
    fake.user = "sato";
    await open(127);
    await open(124);
    await okay.getByRole("button", { name: "承認…" }).click();
    await okay.getByRole("button", { name: "承認", exact: true }).click();
    await okay.getByText("承認待ち（1 / 2 人）").waitFor();
    expect(await okay.getByRole("button", { name: "承認…" }).count()).toBe(0);
  });

  it("サブチケットが残っている完了と、過去の日付の期限は、保存の前に確かめる。やめれば元のまま", async () => {
    await open(127);
    const [state, due] = [at(127).state, at(127).due];
    const finish = article(127).getByRole("button", { name: "完了へ", exact: true });
    const field = article(127).getByLabel("期限", { exact: true });
    await finish.click();
    await box().getByText(/^TKT-000127 のサブチケット 4 件が未完了（TKT-\d+・TKT-\d+・TKT-\d+ など）。このまま完了にする$/).waitFor();
    await box().getByRole("button", { name: "キャンセル" }).click();
    expect(at(127).state).toBe(state);
    const typed = await field.inputValue();
    await field.fill("2020-01-02");
    await field.blur();
    await box().getByText(/^TKT-000127 の期限が 2020\/1\/2（[\d]+ 日前）。このまま保存する$/).waitFor();
    await box().getByRole("button", { name: "キャンセル" }).click();
    await expect.poll(() => field.inputValue()).toBe(typed);
    expect(at(127).due).toBe(due);
    // そのまま保存もできる
    await field.fill("2020-01-02");
    await field.press("Enter");
    await box().getByRole("button", { name: "保存", exact: true }).click();
    await expect.poll(() => at(127).due).toBe(Date.parse("2020-01-02T23:59:59+09:00"));
    await finish.click();
    await box().getByRole("button", { name: "完了にする" }).click();
    await expect.poll(() => at(127).stateClass).toBe("DONE");
    // サブチケットのないチケットは聞かずに
    await open(131);
    await article(131).getByRole("button", { name: "完了へ", exact: true }).click();
    await expect.poll(() => at(131).stateClass).toBe("DONE");
    expect(await box().count()).toBe(0);
  });
});

describe("まとめて編集", () => {
  const bar = () => page.getByRole("toolbar", { name: "まとめて編集" });
  const mark = async (...list: number[]) => { for (const no of list) await page.getByRole("checkbox", { name: `${at(no).no} を選択` }).click(); };

  it("変える項目をためて、一度に送る", async () => {
    await page.goto(`${url}#tickets/${DEV}/list`);
    await mark(130, 116, 112);
    await bar().getByText("3 件を選択中").waitFor();
    await choose(bar().getByRole("button", { name: "担当", exact: true }), /鈴木/);
    await choose(bar().getByRole("button", { name: "優先度", exact: true }), "高");
    await bar().getByRole("button", { name: "ラベル", exact: true }).click();
    await page.getByLabel("足すラベル").fill("年明け");
    await page.getByLabel("足すラベル").press("Enter");
    await page.keyboard.press("Escape");
    await bar().getByRole("button", { name: "3 件に適用" }).click();
    await page.getByText("3 件を変更", { exact: true }).waitFor();
    expect({ ...last("bulk"), ids: [...last("bulk").ids].sort() }).toEqual({ ids: [112, 116, 130].map((n) => at(n).id), set: { assignee: "suzuki", priority: "HIGH" }, addLabels: ["年明け"] });
    expect([130, 116, 112].map((n) => [at(n).assignee, at(n).priority, at(n).labels])).toEqual([130, 116, 112].map(() => ["suzuki", "HIGH", ["年明け"]]));
    await expect.poll(() => bar().count()).toBe(0);
  });

  it("断られたものは、理由を出して印を残す", async () => {
    const can = fake.can;
    fake.can = (r) => ({ ...can(r), work: r.id !== at(116).id && can(r).work });
    await mark(116, 112);
    await choose(bar().getByRole("button", { name: "優先度", exact: true }), "低");
    await bar().getByRole("button", { name: "2 件に適用" }).click();
    await bar().getByText(/1 件は変更不可（印を残す）: .*TKT-000116/).waitFor();
    await bar().getByText("1 件を選択中").waitFor();
    fake.can = can;
    expect([at(116).priority, at(112).priority]).toEqual(["HIGH", "LOW"]);
    await bar().getByRole("button", { name: "選択を解除" }).click();
    await expect.poll(() => bar().count()).toBe(0);
  });

  it("サブチケットが残っている完了は確かめ、過去の日付の期限は一言出す", async () => {
    at(112).parent = at(130).id;
    at(116).parent = at(130).id;
    await page.reload();
    await mark(130, 116);
    await choose(bar().getByRole("button", { name: "状態", exact: true }), "完了");
    await bar().getByRole("button", { name: "期限", exact: true }).click();
    await page.getByLabel("期限", { exact: true }).last().fill("2020-01-02");
    await page.keyboard.press("Enter");
    await bar().getByText(/^期限が過去の日付: 2020\/1\/2（\d+ 日前）$/).waitFor();
    const before = fake.asked.filter((x) => x.path === "bulk").length;
    await bar().getByRole("button", { name: "2 件に適用" }).click();
    // いっしょに完了にする 116 は数えない
    await box().getByText("選んだチケットのうち 1 件に、未完了のサブチケットが合わせて 1 件残っている。このまま完了にする").waitFor();
    await box().getByRole("button", { name: "キャンセル" }).click();
    expect(fake.asked.filter((x) => x.path === "bulk").length).toBe(before);
    await bar().getByText("2 件を選択中").waitFor();
    await bar().getByRole("button", { name: "選択を解除" }).click();
    at(112).parent = at(116).parent = "";
    await page.reload();
  });
});

describe("保存した検索", () => {
  const saved = () => page.getByRole("region", { name: "保存した検索" });

  it("押すと、その条件で出す", async () => {
    await saved().getByRole("button", { name: /^本番の不具合/ }).click();
    const shown = () => page.locator(".ticketRow").evaluateAll((list) => list.map((x) => (x as HTMLElement).dataset.ticket!).sort());
    await expect.poll(shown).toEqual([...fake.rows.values()].filter((r) => r.project === DEV && r.kind === "DK1" && r.stateClass !== "DONE").map((r) => r.no).sort());
    expect(await page.getByRole("button", { name: "検索を保存" }).isDisabled()).toBe(true);
  });

  it("今の条件を名前を付けて保存し、名前を変え、公開し、削除する", async () => {
    await page.getByLabel("検索", { exact: true }).or(page.getByRole("searchbox")).first().fill("NITF");
    await page.getByRole("button", { name: "検索を保存" }).click();
    await page.getByLabel("検索の名前").fill("NITF の不具合");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await saved().getByRole("button", { name: /^NITF の不具合/ }).waitFor();
    expect(setting("SEARCH", "NITF の不具合")).toMatchObject({ shared: false, owner: "sato", body: { q: "NITF", filter: { kind: ["DK1"] } } });
    const menu = async (name: string, item: string) => {
      await saved().getByText(name, { exact: true }).hover();
      await saved().getByRole("button", { name: `検索「${name}」の操作` }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    await menu("NITF の不具合", "名前を変更…");
    await box().getByLabel("検索の名前").fill("大きい NITF");
    await box().getByRole("button", { name: "変更", exact: true }).click();
    await menu("大きい NITF", "全員に公開");
    await expect.poll(() => setting("SEARCH", "大きい NITF")?.shared).toBe(true);
    await menu("大きい NITF", "削除…");
    await box().getByRole("button", { name: "削除", exact: true }).click();
    await expect.poll(() => setting("SEARCH", "大きい NITF")).toBeUndefined();
    expect(await saved().getByText("大きい NITF").count()).toBe(0);
  });
});

describe("設定の続きのタブ", () => {
  const form = () => page.getByRole("region", { name: /の設定$/ });
  const tab = (name: string) => form().getByRole("tab", { name, exact: true }).click();
  const save = async () => {
    await form().getByRole("button", { name: "保存", exact: true }).click();
    await form().getByText("保存していない変更あり").waitFor({ state: "detached" });
  };

  it("項目: 足して、状態ごとの必須と非表示を決める", async () => {
    await page.goto(`${url}#tickets/${DEV}/settings`);
    await tab("項目");
    await form().getByRole("button", { name: "項目", exact: true }).click();
    const one = form().getByRole("group", { name: "新しい項目" });
    await one.getByLabel("入力の形").selectOption("choice");
    await one.getByLabel("選択肢（1 行に 1 つ）").fill("東\n西\n");
    await one.getByLabel("項目の名前").fill("拠点");
    await form().getByLabel("拠点を完了で必須に").click();
    await form().getByLabel("影響を非表示に").click();
    await save();
    const v = setting("FIELD")!.body as { fields: { id: string }[]; required: Record<string, string[]>; hidden: string[] };
    expect(v.fields.at(-1)).toEqual({ id: "F4", name: "拠点", type: "choice", choices: ["東", "西"] });
    expect([v.required, v.hidden]).toEqual([{ DS6: ["fixedVersion", "custom:F4"] }, ["impact"]]);
  });

  it("目標の時間: 時間で入れて分で保存。休業日を足す", async () => {
    await tab("目標の時間");
    await form().getByLabel("中の解決の目標（時間）").fill("45");
    await form().getByLabel("中の解決の目標（時間）").press("Tab");
    await form().getByText("5 営業日").waitFor();
    await form().getByLabel("休業日を追加").fill("2027-01-04");
    await form().getByLabel("休業日を追加").press("Enter");
    await form().getByText(/1\/4（月）/).waitFor();
    await save();
    expect(setting("SLA")!.body).toMatchObject({ targets: { MIDDLE: { response: 540, resolve: 2700 } }, hours: { holidays: ["2027-01-01", "2027-01-04"] } });
  });

  it("進める順番: 前後だけにして、1 つ足す", async () => {
    await tab("進める順番");
    await form().getByText("今は制限なし（どの状態からどの状態へも進める）").waitFor();
    await form().getByRole("button", { name: "並びの前後だけにする" }).click();
    await form().getByLabel("新規から完了へ").click();
    await save();
    expect((setting("FLOW")!.body as { moves: Record<string, string[]> }).moves.DS1).toEqual(["DS2", "DS6"]);
  });

  it("承認: 決まりの文が出る。保存せずに移ろうとすると聞く", async () => {
    await tab("承認");
    await form().getByText("「変更」のチケットは、「完了」に入る前に 2 人の承認が必要").waitFor();
    await form().getByLabel("必要な人数").fill("1");
    await form().getByText("「変更」のチケットは、「完了」に入る前に 1 人の承認が必要").waitFor();
    await tab("自動化");
    await box().getByRole("button", { name: "キャンセル" }).click();
    await save();
    expect(setting("APPROVAL")!.body).toMatchObject({ count: 1 });
  });

  it("自動化: 作る・止める", async () => {
    await tab("自動化");
    await form().getByRole("button", { name: "自動化", exact: true }).click();
    await box().getByLabel("名前", { exact: true }).fill("放置を知らせる");
    await box().getByLabel("きっかけ").selectOption("STALE");
    await box().getByLabel("動いていない日数").fill("14");
    const act = box().getByRole("group", { name: "動作 1" });
    if (!(await act.count())) await box().getByRole("button", { name: "動作", exact: true }).click();
    await act.getByLabel("動作 1").first().selectOption("comment");
    await act.getByRole("textbox").fill("14 日動きなし");
    // 答えが届かず、もう一度押しても 2 つにならない（同じ ID で頼む）
    fake.refuse.setting_save = "応答なし";
    await box().getByRole("button", { name: "作成", exact: true }).click();
    await box().getByText("応答なし").waitFor();
    await box().getByRole("button", { name: "作成", exact: true }).click();
    await form().getByRole("listitem", { name: "放置を知らせる" }).waitFor();
    const ids = fake.asked.filter((x) => x.path === "setting_save" && x.body.set.name === "放置を知らせる").map((x) => x.body.newId);
    expect([ids.length, new Set(ids).size]).toEqual([2, 1]);
    expect(setting("RULE", "放置を知らせる")!.body).toEqual({ on: "STALE", days: 14, if: [], then: [{ do: "comment", text: "14 日動きなし" }] });
    await form().getByRole("switch", { name: "緊急は佐藤へを使用" }).click();
    await expect.poll(() => setting("RULE", "緊急は佐藤へ")!.active).toBe(false);
  });

  it("自動化: 作られたら、人・チーム・開発者グループに知らせる", async () => {
    await tab("自動化");
    await form().getByRole("button", { name: "自動化", exact: true }).click();
    await box().getByLabel("名前", { exact: true }).fill("起票を知らせる");
    const act = box().getByRole("group", { name: "動作 1" });
    if (!(await act.count())) await box().getByRole("button", { name: "動作", exact: true }).click();
    await act.getByLabel("動作 1").first().selectOption("notify");
    await box().getByText("中身のない動作あり").waitFor();
    await act.getByLabel("開発者グループ").click();
    await choose(act.getByRole("button", { name: "チーム", exact: true }), /解析 1 班/);
    await box().getByText("作られたとき: 解析 1 班・開発者グループに知らせる").waitFor();
    // 条件がなければ、すべてに効くことを保存の前に出す（保存はできる）
    const all = box().getByText("条件なし: きっかけに当たるすべてのチケットに効く");
    await all.waitFor();
    await box().getByRole("button", { name: "条件", exact: true }).click();
    await expect.poll(() => all.count()).toBe(0);
    await box().getByRole("button", { name: "条件 1を外す" }).click();
    await all.waitFor();
    await box().getByRole("button", { name: "作成", exact: true }).click();
    await form().getByRole("listitem", { name: "起票を知らせる" }).waitFor();
    const team = fake.home.teams.find((t) => t.name === "解析 1 班")!.id;
    expect(setting("RULE", "起票を知らせる")!.body).toEqual({ on: "CREATE", if: [], then: [{ do: "notify", users: [], teams: [team], developers: true }] });
  });

  it("自動化: つないだデータの動きで状態を進める。定期処理が止まっていれば知らせる", async () => {
    await tab("自動化");
    await form().getByRole("button", { name: "自動化", exact: true }).click();
    await box().getByLabel("名前", { exact: true }).fill("判読が済んだら確認へ");
    await box().getByLabel("きっかけ").selectOption("DATA:READ");
    await box().getByText("定期処理が確かめたときに動く").waitFor();
    const act = box().getByRole("group", { name: "動作 1" });
    if (!(await act.count())) await box().getByRole("button", { name: "動作", exact: true }).click();
    await act.getByLabel("動作 1").first().selectOption("set:state");
    await act.getByLabel("状態の値").selectOption("DS5");
    await box().getByText(/^つないだ画像が判読済みになったとき: 状態を/).waitFor();
    await box().getByRole("button", { name: "作成", exact: true }).click();
    const row = form().getByRole("listitem", { name: "判読が済んだら確認へ" });
    await row.getByText("確認はまだ").waitFor();
    expect(setting("RULE", "判読が済んだら確認へ")!.body).toEqual({ on: "DATA", data: "READ", if: [], then: [{ do: "set", field: "state", value: "DS5" }] });
    // 見本の繰り返しは、6 日前に確かめたきり
    await form().getByText(/^定期処理が .+ から動いていない/).waitFor();
  });

  it("テンプレート: 作ると、登録の窓で値とサブチケットが付く", async () => {
    await tab("テンプレート");
    await form().getByRole("button", { name: "テンプレート", exact: true }).click();
    await box().getByLabel("名前", { exact: true }).fill("新しい PC");
    await box().getByLabel("題名", { exact: true }).fill("新しい PC の用意");
    await box().getByRole("button", { name: "サブチケット", exact: true }).click();
    await box().getByLabel("サブチケット 1 の題名").fill("MIKAGE を入れる");
    await box().getByRole("button", { name: "作成", exact: true }).click();
    await form().getByRole("listitem", { name: "新しい PC" }).waitFor();
    expect(setting("TEMPLATE", "新しい PC")!.body).toEqual({ set: { title: "新しい PC の用意" }, children: [{ title: "MIKAGE を入れる" }] });
  });

  it("繰り返し: 次に作る日時を出し、題名がないと作れない", async () => {
    await tab("繰り返し");
    await form().getByRole("button", { name: "繰り返し", exact: true }).click();
    expect(await box().getByRole("button", { name: "作成", exact: true }).isDisabled()).toBe(true);
    await box().getByLabel("間隔の単位").selectOption("MONTH");
    await box().getByLabel("日", { exact: true }).selectOption("-1");
    await box().getByLabel("題名", { exact: true }).fill("月末の報告");
    await box().getByText(/^次: .+、.+、.+/).waitFor();
    await box().getByRole("button", { name: "作成", exact: true }).click();
    await form().getByRole("listitem", { name: "月末の報告" }).getByText(/末日/).waitFor();
    expect(setting("REPEAT", "月末の報告")!.body).toMatchObject({ every: "MONTH", n: 1, day: -1, set: { title: "月末の報告" } });
  });
});

it("設定が登録の窓と詳細に効く: 独自の項目・使わない項目・テンプレート・進める順番", async () => {
  await page.goto(`${url}#tickets/${DEV}/list`);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "新規チケット" }).first().click();
  await box().getByLabel("拠点").waitFor();
  expect(await box().getByLabel("影響", { exact: true }).count()).toBe(0);
  await choose(box().getByRole("button", { name: "テンプレート" }), "新しい PC");
  await expect.poll(() => box().getByLabel("題名", { exact: true }).inputValue()).toBe("新しい PC の用意");
  await box().getByLabel("拠点").selectOption("西");
  await box().getByRole("button", { name: "作成", exact: true }).click();
  await page.getByRole("article").getByText("新しい PC の用意").first().waitFor();
  expect(last("save")).toMatchObject({ project: DEV, template: setting("TEMPLATE", "新しい PC")!.id, set: { title: "新しい PC の用意", custom: { F4: "西" } } });
  const made = [...fake.rows.values()].at(-1)!;
  expect(made.stateClass).toBe("TODO");
  const no = Number(made.no.slice(4));
  await article(no).getByRole("button", { name: /受付済み/ }).first().waitFor();
  expect(await article(no).getByRole("button", { name: /^対応中/ }).count()).toBe(0);
});

it("ページの誤りなし", () => expect(errors).toEqual([]));
