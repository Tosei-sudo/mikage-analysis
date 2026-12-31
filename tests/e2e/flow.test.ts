// SQL・地図の画面の「組み立て」: 表と部品をドラッグして図を作り、実行する。結合・線の間・元に戻す・途中の件数・ファイル・SQL の入力欄へ。
import { readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { toView } from "./menu";

let browser: Browser;
let page: Page;
const errors: string[] = [];

type Win = { __analysis: { sql: Record<string, { value: any }> } };
const idle = () => page.waitForFunction(() => !(window as unknown as Win).__analysis.sql.running.value, null, { timeout: 60_000 });
const answer = () => page.evaluate(() => {
  const s = (window as unknown as Win).__analysis.sql;
  const r = s.result.value;
  return { error: s.error.value as string, sql: r?.sql as string, columns: r?.columns as string[], rows: r?.rows as unknown[][] };
});
async function go() {
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await idle();
  return answer();
}
/** 同じ問いを SQL の入力欄で実行した答え（図は残る）。 */
async function byHand(sql: string) {
  await mode("SQL");
  await page.fill(".editor textarea", sql);
  const r = await go();
  await mode("組み立て");
  await page.waitForSelector(".flowCanvas .react-flow__node");
  await still();
  return r;
}
const mode = (name: string) => page.getByRole("radio", { name, exact: true }).click();
const side = () => page.locator(".flowSide");
const node = (id: string) => page.locator(`[data-node=${id}]`);
const nodes = () => page.$$eval("[data-node]", (l) => l.map((x) => x.getAttribute("data-node")).sort());
/** 部品を部品・図・線へ落とす。 */
const drop = (kind: string, id: string) => page.locator(`[data-part=${kind}]`).dragTo(node(id));
async function table(name: string) {
  await page.fill("[aria-label='表を検索']", name);
  return page.locator(".sqlNav .tbl[draggable=true]").filter({ hasText: name }).first();
}
const center = async (sel: string) => { const b = (await page.locator(sel).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
async function draw(from: string, to: string, port = "in") {
  const [a, b] = [await center(`[data-node=${from}] .react-flow__handle.source`), await center(`[data-node=${to}] .react-flow__handle[data-handleid=${port}]`)];
  await page.mouse.move(...a);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, b[1], { steps: 4 });
  await page.mouse.move(...b, { steps: 4 });
  await page.mouse.up();
}
/** 図が動き終わるまで（全体が見えるように動く）。 */
const still = () => page.waitForTimeout(400);

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(inject("page"));
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
  await toView(page, "#viewSql");
  await mode("組み立て");
  await page.waitForSelector(".flowCanvas .react-flow__pane");
});
afterAll(async () => { await browser?.close(); });

describe("組み立て", () => {
  it("表を図に、部品を表の上に落として実行。手で書いた SQL と同じ答え", async () => {
    expect(await page.isDisabled(".sqlBar button.primary")).toBe(true);
    await (await table("TBL_OBSERVATION")).dragTo(page.locator(".flowCanvas"), { targetPosition: { x: 120, y: 60 } });
    await page.waitForSelector("[data-node=table1]");
    // 落とす先の印が付いてもカードは隠れない（隠れると、その瞬間に落としたものがつながらない）
    await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>(".react-flow__node[data-id=table1]")!;
      new MutationObserver(() => { if (card.style.visibility === "hidden") card.dataset.hid = "1"; }).observe(card, { attributes: true, attributeFilter: ["style"] });
    });
    await drop("filter", "table1");
    await page.waitForSelector("[data-node=filter1]");
    expect(await page.getAttribute(".react-flow__node[data-id=table1]", "data-hid")).toBeNull();
    await side().getByRole("button", { name: "条件を追加" }).click();
    await side().getByLabel("列", { exact: true }).selectOption("KIND");
    await side().getByLabel("比較方法").selectOption("starts");
    await side().getByLabel("値", { exact: true }).fill("船舶");
    await still();
    await drop("group", "filter1");
    await page.waitForSelector("[data-node=group1]");
    await side().getByLabel("まとめる列を追加").selectOption("KIND");
    const r = await go();
    expect(r.error).toBe("");
    expect(r.columns).toEqual(["KIND", "件数"]);
    expect(r.rows.length).toBeGreaterThan(0);
    const hand = await byHand("SELECT KIND, COUNT(*) AS 件数 FROM TBL_OBSERVATION WHERE KIND LIKE '船舶%' GROUP BY 1 ORDER BY 2 DESC");
    expect([...r.rows].sort()).toEqual([...hand.rows].sort());
    // 図はそのまま残り、結果の件数がカードに
    expect(await nodes()).toEqual(["filter1", "group1", "table1"]);
    await go();
    await expect.poll(() => node("group1").innerText()).toContain(String(r.rows.length));
  });

  it("列を続けて選ぶとき、名前の欄が出ても下の列は動かない", async () => {
    await still();
    await drop("columns", "group1");
    await page.waitForSelector("[data-node=columns1]");
    await side().getByRole("button", { name: "なし", exact: true }).click();
    const last = side().getByRole("checkbox").last();
    const top = async () => (await last.boundingBox())!.y;
    const before = await top();
    await side().getByRole("checkbox").first().click();
    await side().getByLabel(/の結果での名前$/).waitFor();
    expect(await top()).toBe(before);
    await node("columns1").click();
    await page.keyboard.press("Delete");
    await expect.poll(nodes).toEqual(["filter1", "group1", "table1"]);
  });

  it("途中の件数と、ここまでを実行", async () => {
    await page.getByRole("button", { name: "途中の件数" }).click();
    const n = (await byHand("SELECT COUNT(*) FROM TBL_OBSERVATION WHERE KIND LIKE '船舶%'")).rows[0][0];
    await expect.poll(() => node("filter1").innerText()).toContain(String(n));
    await node("filter1").hover();
    await page.getByRole("button", { name: "絞り込みまでを実行" }).click();
    await page.waitForTimeout(100);
    await idle();
    expect((await answer()).rows).toHaveLength(Number(n));
    expect(await node("filter1").innerText()).toContain("結果");
  });

  it("表を部品の上に落とすと結合（つなぐ列は自動）。線を引き直せる", async () => {
    await still();
    await (await table("TBL_IMAGE_CATALOG")).dragTo(node("filter1"));
    await page.waitForSelector("[data-node=join1]");
    const keys = await side().locator("select[aria-label='左の列'], select[aria-label='右の列']").evaluateAll((l) => l.map((x) => (x as HTMLSelectElement).value));
    expect(keys).toEqual(["IMAGE_ID", "IMG_ID"]);
    await page.getByRole("tab", { name: "生成した SQL" }).click();
    await still();
    await node("join1").hover();
    await page.getByRole("button", { name: "結合までを実行" }).click();
    await page.waitForTimeout(100);
    await idle();
    const r = await answer();
    expect(r.error).toBe("");
    expect(r.sql).toContain("LEFT JOIN TBL_IMAGE_CATALOG AS b ON a.IMAGE_ID = b.IMG_ID");
    expect(await page.textContent(".flowSql")).toBe(r.sql);
    await page.getByRole("tab", { name: "設定" }).click();
    // 結合の先を、集計につなぐ（集計の入力は 1 本: 絞り込みからの線は替わる）
    await draw("join1", "group1");
    await expect.poll(() => page.$$eval(".react-flow__edge", (l) => l.map((x) => x.getAttribute("data-id")).sort())).toEqual(["filter1->join1:left", "join1->group1:in", "table1->filter1:in", "table2->join1:right"]);
  });

  it("線の上に落とすと間に入る。Delete で消えてつなぎ直し、Ctrl+Z で戻る", async () => {
    await still();
    const at = await page.locator("[data-id='table1->filter1:in'] path").first().evaluate((p) => {
      const path = p as unknown as SVGPathElement;
      const q = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
      return [q.x, q.y];
    });
    const box = (await page.locator(".flowCanvas").boundingBox())!;
    await page.locator("[data-part=calc]").dragTo(page.locator(".flowCanvas"), { targetPosition: { x: at[0] - box.x, y: at[1] - box.y } });
    await page.waitForSelector("[data-node=calc1]");
    const lines = () => page.$$eval(".react-flow__edge", (l) => l.map((x) => x.getAttribute("data-id")!).filter((x) => /table1|calc1/.test(x)).sort());
    await expect.poll(lines).toEqual(["calc1->filter1:in", "table1->calc1:in"]);
    await still();
    await node("calc1").click();
    await page.keyboard.press("Delete");
    await expect.poll(lines).toEqual(["table1->filter1:in"]);
    await page.keyboard.press("Control+z");
    await expect.poll(lines).toEqual(["calc1->filter1:in", "table1->calc1:in"]);
    await page.getByRole("button", { name: "元に戻す" }).click();
    await expect.poll(lines).toEqual(["table1->filter1:in"]);
  });

  it("棚を押すと選んだ部品の先に。足りない設定はカードに出て、実行できない", async () => {
    await still();
    await node("group1").click();
    await page.click("[data-part=union]");
    await page.waitForSelector("[data-node=union1]");
    expect(await node("union1").innerText()).toContain("2 本以上の線を接続");
    await page.getByRole("button", { name: "この部品を削除" }).click();
    await expect.poll(nodes).toEqual(["filter1", "group1", "join1", "table1", "table2"]);
  });

  it("保存して、すべて消して、開くと同じ図。SQL の入力欄へも写せる", async () => {
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "図を保存" }).click()]);
    const saved = readFileSync((await file.path())!, "utf8");
    expect(JSON.parse(saved)).toMatchObject({ format: "mikage-sql-flow", version: 1 });
    await page.getByRole("tab", { name: "生成した SQL" }).click();
    const sql = await page.textContent(".flowSql");
    await page.getByRole("button", { name: "図をすべて消去" }).click();
    await expect.poll(nodes).toEqual([]);
    await page.setInputFiles("input[aria-label='図を開く']", { name: "図.json", mimeType: "application/json", buffer: Buffer.from(saved) });
    await expect.poll(nodes).toEqual(["filter1", "group1", "join1", "table1", "table2"]);
    await expect.poll(() => page.textContent(".flowSql")).toBe(sql);
    await page.getByRole("button", { name: "SQL で編集" }).click();
    expect(await page.inputValue(".editor textarea")).toBe(sql);
    await mode("組み立て");
    await expect.poll(nodes).toHaveLength(5);
  });

  it("結果を地図にすると 1 行にたたみ、左の表を押すと開いて図に足す", async () => {
    await page.click(".results [role=radio]:has-text('地図')");
    await page.waitForSelector(".foldedInput");
    expect(await page.isVisible(".flowCanvas")).toBe(false);
    await page.click(".sideTabs button:has-text('データ')");
    await page.fill("[aria-label='表を検索']", "TBL_NAMED_AREA");
    await page.click(".sqlSide button:has-text('TBL_NAMED_AREA')");
    await page.waitForSelector("[data-node=table3]");
    expect(await page.isVisible(".flowCanvas")).toBe(true);
  });

  it("ページのエラーなし", () => {
    expect(errors).toEqual([]);
  });
});
