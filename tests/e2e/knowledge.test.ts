// タブ「ナレッジ」: 記事を探す・読む・書く。窓口は本物（QGIS_SKYWATCH の analysis_server）で、管理人（root・全部の担当）と
// 書く人（sato・判読だけ）の 2 台を立て、同じ模擬サーバーの表を読み書きする。このページは ArcGIS へ書かず（notARead）、下書きも
// 記事もブラウザに残さない。見本の記事（KN-SAMPLE01〜04）は変えない。模擬サーバーのデータはほかの e2e と共有なので、書いたものは最後に消す。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const GDAL = spawnSync(PYTHON, ["-c", "from osgeo import gdal"], { encoding: "utf-8" }).status === 0;
const REST = `http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services`;
const ARTICLES = "Knowledge/FeatureServer/0";
const FIGURES = "Knowledge/FeatureServer/2";
const REVISIONS = "Knowledge/FeatureServer/3";
const TABLES = [ARTICLES, "Knowledge/FeatureServer/1", FIGURES, REVISIONS];

let browser: Browser;
const servers: ChildProcess[] = [];
/** 管理人（root）と、書く人（sato）のページ。 */
let boss: Page;
let writer: Page;
let bossUrl = "";
const errors: string[] = [];
const writes: string[] = [];
const had = new Map<string, Set<number>>();

function start(user: string, ...more: string[]): Promise<string> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config"), ...more], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, USERNAME: user } });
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
type Row = Record<string, string | number | null>;
async function rows(layer: string, where = "1=1"): Promise<Row[]> {
  const r = await fetch(`${REST}/${layer}/query?where=${encodeURIComponent(where)}&outFields=*&f=json`);
  return ((await r.json()) as { features: { attributes: Row }[] }).features.map((f) => f.attributes);
}
async function open(at: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
  page.setDefaultTimeout(6_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on("request", (r) => { const w = notARead(r); if (w) writes.push(w); });
  await page.goto(at);
  await page.locator("#knowledgeRoot").waitFor({ timeout: 60_000 });
  return page;
}
async function shoot(page: Page, name: string): Promise<void> {
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `knowledge-${name}.png`) });
}

const titles = (p: Page) => p.locator(".knowledgeRow > span:first-child").allInnerTexts();
const side = (p: Page, name: string | RegExp) => p.getByRole("navigation", { name: "記事を絞り込む" }).getByRole("button", { name });
const article = (p: Page) => p.locator("article");
const body = (p: Page) => p.getByRole("textbox", { name: "本文" });
const kept = (p: Page) => p.getByRole("status", { name: "下書き" });
const said = (p: Page, text: string | RegExp) => p.getByText(text).first().waitFor();
const idOf = (p: Page) => /KN-[0-9A-Z]{8}/.exec(p.url())![0];
const doc = async (id: string) => (await rows(ARTICLES, `KNOWLEDGE_ID='${id}'`))[0];
type Win = { __analysis: { knowledge: { refresh: () => Promise<void>; openArticle: (id: string) => Promise<void> } } };
/** ほかの人の保存に気づくまで、一覧を読み直す（MIKAGE は記事を 15 秒覚えている。ページが自分で読み直すのは 1 分ごと）。 */
const until = (p: Page, there: () => Promise<number>) =>
  expect.poll(async () => { await p.evaluate(() => (window as unknown as Win).__analysis.knowledge.refresh()); return there(); }, { timeout: 30_000, interval: 500 }).toBeGreaterThan(0);
async function write(p: Page, title: string, kind = "見分け方"): Promise<void> {
  await p.getByRole("button", { name: "記事を書く" }).click();
  await p.getByRole("textbox", { name: "題名" }).fill(title);
  if (kind !== "見分け方") await p.getByRole("radio", { name: kind }).click();
}
/** 画像を 1 枚、本文に貼り付ける。 */
const paste = (p: Page, color: string) => p.evaluate(async (fill) => {
  const c = Object.assign(document.createElement("canvas"), { width: 320, height: 200 });
  const g = c.getContext("2d")!;
  g.fillStyle = fill;
  g.fillRect(0, 0, 320, 200);
  const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), "image/png"));
  const data = new DataTransfer();
  data.items.add(new File([blob], "image.png", { type: "image/png" }));
  document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}, color);

beforeAll(async () => {
  const [a, b] = await Promise.all([start("root"), start("sato", "--roles", "OBSERVER")]);
  bossUrl = a;
  for (const t of TABLES) had.set(t, new Set((await rows(t)).map((x) => Number(x.OBJECTID))));
  browser = await chromium.launch();
  [boss, writer] = await Promise.all([open(`${a}#knowledge`), open(`${b}#knowledge`)]);
});
afterAll(async () => {
  for (const t of TABLES) {
    const more = (await rows(t)).map((x) => Number(x.OBJECTID)).filter((id) => !had.get(t)?.has(id));
    if (more.length) await fetch(`${REST}/${t}/deleteFeatures`, { method: "POST", body: new URLSearchParams({ objectIds: more.join(","), f: "json" }) });
  }
  await browser?.close();
  for (const s of servers) s.kill();
});

describe("探す・読む", () => {
  it("新しい順の一覧。種類と分類で絞り、数は選ぶと出る記事の数", async () => {
    await expect.poll(() => titles(boss)).toHaveLength(4);
    await side(boss, /^判読の要領/).click();
    await expect.poll(() => titles(boss)).toEqual(["SAR で船の向きを決める手順"]);
    await side(boss, /^すべて/).click();
    expect(await side(boss, /^貨物船\s*1$/).count()).toBe(1);
    await side(boss, /^貨物船\s*1$/).click();
    await expect.poll(() => titles(boss)).toEqual(["コンテナ船と貨物船の見分け方"]);
    await side(boss, /^すべて/).click();
  });

  it("言葉で探すと本文の当たった行も。1 件なら Enter で開き、アドレスに ID", async () => {
    const box = boss.getByRole("searchbox", { name: "記事の検索" });
    await box.fill("ハッチの間");
    await expect.poll(() => titles(boss)).toEqual(["コンテナ船と貨物船の見分け方"]);
    expect(await boss.locator(".knowledgeRow mark").allInnerTexts()).toContain("ハッチの間");
    await box.press("Enter");
    await article(boss).getByRole("heading", { name: "コンテナ船と貨物船の見分け方" }).waitFor();
    expect(new URL(boss.url()).hash).toBe("#knowledge/KN-SAMPLE01");
    await article(boss).getByRole("cell", { name: "ハッチの間に立つ" }).waitFor();
    expect(await article(boss).getByRole("note").innerText()).toContain("候補の種別にする");
    await boss.getByRole("button", { name: "検索を消す" }).click();
  });

  it("アドレスの記事を開く。ない記事は、理由", async () => {
    await boss.evaluate(() => { location.hash = "#knowledge/KN-SAMPLE03"; });
    await article(boss).getByRole("heading", { level: 1 }).filter({ hasNotText: "コンテナ船" }).waitFor();
    await boss.evaluate(() => { location.hash = "#knowledge/KN-NOTHERE1"; });
    await article(boss).getByRole("button", { name: "もう一度" }).waitFor();
    await boss.evaluate(() => { location.hash = "#knowledge/KN-SAMPLE01"; });
    await article(boss).getByRole("heading", { name: "コンテナ船と貨物船の見分け方" }).waitFor();
  });
});

const TITLE = "タンカーの見分け方（e2e）";
let made = "";
describe("書く", () => {
  it("書いている間に下書きを表へ保存。閉じても「自分の下書き」から続きが書ける。ほかの人には見えない", async () => {
    await write(writer, TITLE);
    await writer.getByRole("textbox", { name: "題名" }).press("Enter");
    await writer.keyboard.type("甲板の配管で分ける。");
    await writer.getByRole("button", { name: "分類・個体", exact: true }).click();
    await writer.getByRole("textbox", { name: "分類・個体を追加を検索" }).fill("コンテナ");
    await writer.getByRole("option", { name: "船舶 › 貨物船 › コンテナ船" }).click();
    await writer.keyboard.press("Escape");
    // ひな形の表の列は、選んだ分類の名前に
    await body(writer).getByRole("columnheader", { name: "コンテナ船" }).waitFor();
    await body(writer).getByRole("cell").nth(1).click();
    await writer.keyboard.type("船尾に船橋");
    await writer.keyboard.press("Enter"); // 下のセルへ
    await writer.keyboard.type("船尾に 1 本");
    await expect.poll(() => kept(writer).innerText()).toMatch(/下書きは自動で保存（\d+:\d+）/);
    const [draft] = await rows(REVISIONS, `TITLE='${TITLE}'`);
    expect(draft).toMatchObject({ STATE: "DRAFT", SUMMARY: "甲板の配管で分ける。" });
    expect(draft.BODY).toContain("| 船尾 | 船尾に船橋 |\n| 煙突 | 船尾に 1 本 |");
    await shoot(writer, "write");
    await writer.getByRole("button", { name: "取消" }).click();
    await writer.getByRole("dialog").getByRole("button", { name: "下書きに残して閉じる" }).click();
    await side(writer, /^自分の下書き/).click();
    await expect.poll(() => titles(writer)).toEqual([TITLE]);
    expect(await titles(boss)).not.toContain(TITLE);
    await writer.locator(".knowledgeRow").click();
    await writer.getByRole("button", { name: "続きを書く" }).click();
    await body(writer).getByRole("cell", { name: "船尾に船橋" }).waitFor();
  });

  it("写真を貼り付けて説明を書き、公開。書かなかった所は記事に出ない", async () => {
    expect(await writer.getByRole("button", { name: /^元に戻す/ }).isDisabled()).toBe(true); // 開いただけなら、戻すものなし
    await body(writer).getByText("見えないときは").click();
    await writer.keyboard.press("End");
    await paste(writer, "#246");
    const caption = writer.getByRole("textbox", { name: /説明/ });
    await caption.fill("配管が中央に走る");
    await writer.getByRole("textbox", { name: "変更のひとこと" }).fill("はじめの版");
    await writer.getByRole("button", { name: "公開", exact: true }).click();
    await said(writer, `「${TITLE}」を公開（版 1）`);
    await article(writer).getByRole("heading", { name: TITLE, level: 1 }).waitFor();
    made = idOf(writer);
    await expect.poll(async () => (await titles(writer))[0]).toBe(TITLE); // 下書きの一覧から、全部の一覧へ
    await article(writer).getByRole("img", { name: "配管が中央に走る" }).waitFor();
    const text = await article(writer).innerText();
    expect(text).toContain("船尾に船橋");
    expect(text).not.toContain("センサーごとの写り方"); // 「光学:」「SAR:」だけの所
    expect(await rows(FIGURES, `KNOWLEDGE_ID='${made}'`)).toHaveLength(1);
    expect(await doc(made)).toMatchObject({ TITLE, REVISION: 1 });
    await shoot(writer, "read");
  });

  it.skipIf(!GDAL)("観測記録から写真: 切り抜きの見本から選ぶと、撮像日時と場所もつく", async () => {
    await writer.getByRole("button", { name: "編集", exact: true }).click();
    await writer.getByRole("button", { name: "観測記録の画像を切り抜いて入れる" }).click();
    const box = writer.getByRole("dialog");
    await box.getByText("画像のある観測記録なし").waitFor();
    await box.getByRole("button", { name: "分類・個体" }).click();
    await writer.getByRole("textbox", { name: "分類・個体を検索" }).fill("貨物船");
    await writer.getByRole("option", { name: "船舶 › 貨物船", exact: true }).click();
    await box.locator("button[aria-pressed] img").first().waitFor({ timeout: 60_000 });
    await box.locator("button[aria-pressed]").first().click();
    await shoot(writer, "records");
    await box.getByRole("button", { name: "1 枚を追加" }).click();
    await body(writer).getByText(/光学・OPT-X1/).waitFor({ timeout: 60_000 });
    await expect.poll(async () => (await rows(FIGURES, `KNOWLEDGE_ID='${made}'`)).filter((x) => x.OBS_ID).length).toBe(1);
    await writer.getByRole("button", { name: "取消" }).click();
    await writer.getByRole("dialog").getByRole("button", { name: "下書きを破棄" }).click();
    await article(writer).getByRole("button", { name: "編集", exact: true }).waitFor();
    expect(await rows(REVISIONS, `KNOWLEDGE_ID='${made}' AND STATE='DRAFT'`)).toHaveLength(0);
  });

  it("書いている間にほかの人が公開したら、違いを見せて、上書きするかを選ぶ。前の版は残り、戻せる", async () => {
    await writer.getByRole("button", { name: "編集", exact: true }).click();
    await body(writer).getByRole("cell", { name: "船尾に船橋" }).click();
    await writer.keyboard.press("End");
    await writer.keyboard.type("（低い）");
    // 管理人が先に公開
    await boss.evaluate((id) => { location.hash = `#knowledge/${id}`; }, made);
    await article(boss).getByRole("heading", { name: TITLE, level: 1 }).waitFor();
    await boss.getByRole("button", { name: "編集", exact: true }).click();
    await body(boss).getByRole("cell", { name: "船尾に 1 本" }).click();
    await boss.keyboard.press("End");
    await boss.keyboard.type("、太い");
    await boss.getByRole("textbox", { name: "変更のひとこと" }).fill("煙突の太さ");
    await boss.getByRole("button", { name: "公開", exact: true }).click();
    await said(boss, `「${TITLE}」を公開（版 2）`);
    // 書いている人は、読み直したときに気づく
    await until(writer, () => writer.getByText("書いている間に、root が版 2 を公開").count());
    await writer.getByRole("button", { name: "公開", exact: true }).click();
    const box = writer.getByRole("dialog");
    await box.getByText("書いている間に、root が版 2 を公開").waitFor();
    expect(await box.innerText()).toContain("煙突の太さ");
    await box.locator("ins", { hasText: "（低い）" }).waitFor();
    expect((await doc(made)).REVISION).toBe(2);
    await shoot(writer, "clash");
    await box.getByRole("button", { name: "自分の版で上書きして公開" }).click();
    await said(writer, `「${TITLE}」を公開（版 3）`);
    expect((await doc(made)).BODY).not.toContain("、太い");
    // 版 2 の中身に戻す
    await writer.getByRole("button", { name: "版 3", exact: true }).click();
    await writer.getByRole("menuitem", { name: /^版 2/ }).click();
    await writer.getByRole("dialog").locator("ins", { hasText: "、太い" }).waitFor();
    await writer.getByRole("dialog").getByRole("button", { name: "この版の中身で編集" }).click();
    await body(writer).getByText("船尾に 1 本、太い").waitFor();
    expect(await writer.getByRole("textbox", { name: "変更のひとこと" }).inputValue()).toBe("版 2 の中身に戻す");
    await writer.getByRole("button", { name: "公開", exact: true }).click();
    await said(writer, `「${TITLE}」を公開（版 4）`);
    expect((await doc(made)).BODY).toContain("、太い");
  });
});

const RULE = "確度の付け方（e2e）";
describe("ルールの承認", () => {
  let id = "";
  it("管理人でない人のルールは、承認待ちに。管理人は、そのアドレスを開くとその場で差し戻せる", async () => {
    await side(writer, /^すべて/).click();
    await write(writer, RULE, "運用のルール");
    await body(writer).getByRole("heading", { name: "決まり" }).click();
    await writer.keyboard.press("End");
    await writer.keyboard.press("Enter");
    await writer.keyboard.type("船名が読めたときだけ「確実」にする。");
    await writer.getByRole("button", { name: "承認を依頼" }).click();
    await said(writer, `「${RULE}」を承認待ちに提出`);
    await writer.getByText("自分の版が承認待ち").waitFor();
    id = idOf(writer);
    expect(await doc(id)).toBeUndefined();
    const page = await open(`${bossUrl}#knowledge/${id}`);
    await page.getByText("sato の版が承認待ち").waitFor();
    await article(page).getByText("船名が読めたときだけ").waitFor();
    await page.getByRole("button", { name: "差し戻し…" }).click();
    expect(await page.getByRole("button", { name: "差し戻す" }).isDisabled()).toBe(true);
    await page.getByRole("textbox", { name: "差し戻しの理由" }).fill("「推定」の決まりも書く");
    await page.getByRole("button", { name: "差し戻す" }).click();
    await expect.poll(async () => (await rows(REVISIONS, `KNOWLEDGE_ID='${id}'`))[0].STATE).toBe("RETURNED");
    await page.close();
  });

  it("書いた人に理由が出て、直して再提出。承認すると公開され、承認した人が管理人に", async () => {
    await writer.evaluate((a) => (window as unknown as Win).__analysis.knowledge.openArticle(a), id);
    await writer.getByText("理由: 「推定」の決まりも書く").waitFor();
    await writer.getByRole("button", { name: "直して再提出" }).click();
    await writer.getByText("root が差し戻し").waitFor(); // 書く画面にも
    await body(writer).getByText("船名が読めたときだけ").click();
    await writer.keyboard.press("End");
    await writer.keyboard.press("Enter");
    await writer.keyboard.type("型まで分かれば「推定」。");
    await writer.getByRole("button", { name: "承認を依頼" }).click();
    await writer.getByText("自分の版が承認待ち").waitFor();
    await until(boss, () => side(boss, /^承認待ち\s*1/).count());
    await side(boss, /^承認待ち\s*1/).click();
    await boss.locator(".knowledgeRow", { hasText: RULE }).click();
    await article(boss).getByText("型まで分かれば").waitFor();
    await shoot(boss, "approve");
    await boss.getByRole("button", { name: "承認して公開" }).click();
    await expect.poll(async () => (await doc(id))?.MANAGER_USER).toBe("root");
    await article(boss).getByText("管理人 root").waitFor();
  });

  it("しまうと一覧から消え、「一覧に戻す」で戻る", async () => {
    await side(boss, /^すべて/).click();
    await boss.getByRole("button", { name: "記事の操作" }).click();
    await boss.getByRole("menuitem", { name: "しまう…" }).click();
    await boss.getByRole("dialog").getByRole("button", { name: "しまう" }).click();
    await boss.getByText("しまった記事（一覧・検索・記録フォームには出ない）").waitFor();
    await expect.poll(() => titles(boss)).not.toContain(RULE);
    await article(boss).getByRole("button", { name: "一覧に戻す" }).click();
    await expect.poll(() => titles(boss)).toContain(RULE);
  });
});

it("ArcGIS へは書かず、ブラウザには記事も下書きも残さない。画面のエラーなし", async () => {
  expect(writes).toEqual([]);
  for (const p of [boss, writer]) {
    const left = await p.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    expect(left).not.toMatch(/e2e）|KN-|配管/);
  }
  expect(errors).toEqual([]);
});
