// 同時の編集（2026-12-23 tsudo「全部作る」）: 編集中の人の表示・先に保存された知らせ・取り込む・合わせて保存・どちらかを選ぶ窓・
// 自分の版を別に残す・編集中に削除・編集中に共有が外れた。作成者（root）の 2 つの画面と、「編集できる」で共有された人（suzuki）の画面で
// 確かめる。書くのは MIKAGE だけ。作ったダッシュボードは最後に消す。
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { fetchAsPage, notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const errors: string[] = [];
const writes: string[] = [];
const servers: ChildProcess[] = [];
let browser: Browser;
/** 先に編集を始めた画面・その間に保存する画面。 */
let a: Page;
let b: Page;
/** 共有された人の画面。 */
let s: Page;

function start(user: string): Promise<string> {
  const server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", inject("config")], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, USERNAME: user } });
  servers.push(server);
  return new Promise((ok, fail) => {
    let out = "";
    server.stdout!.on("data", (x: Buffer) => {
      out += x.toString();
      const m = out.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (m) ok(m[0]);
    });
    server.on("exit", (code) => fail(new Error(`analysis_server が終わった（${code}）`)));
    setTimeout(() => fail(new Error("analysis_server が 20 秒で立たない")), 20_000);
  });
}

async function openPage(url: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.waitForSelector("#dashNew");
  return page;
}

type Sig = { value: unknown; peek(): unknown };
type Dash = Record<string, Sig & ((...x: unknown[]) => unknown)>;
type Win = { __analysis: { S: { cfg: unknown }; dash: Dash } };
type P = { id: string; title: string; text: string; x: number; y: number; w: number; h: number };
const TITLE = "同時の編集の試し";
let id = "";

const state = (page: Page) => page.evaluate(() => {
  const d = (window as unknown as Win).__analysis.dash;
  const l = d.layout.value as { panels: P[]; refresh: number };
  return {
    item: d.item.value as { id: string; title: string; owner: string; revision: number }, editing: d.editing.value as boolean, dirty: d.dirty.value as boolean,
    panels: l.panels.map((p) => p.title).sort(), refresh: l.refresh, of: Object.fromEntries(l.panels.map((p) => [p.id, p])),
  };
});
/** 開き直して編集を始める。 */
const edit = async (page: Page) => {
  await page.evaluate((x) => (window as unknown as Win).__analysis.dash.open(x), id);
  await page.click("#dashEdit");
};
/** パネルを変える（なければ足す）。 */
const put = (page: Page, panel: string, x: object) => page.evaluate(([which, patch]) => {
  const d = (window as unknown as Win).__analysis.dash;
  const had = (d.layout.value as { panels: P[] }).panels.find((p) => p.id === which);
  d.putPanel({ ...(had ?? { ...(d.blankPanel("number") as object), id: which, w: 4, h: 3 }), ...(patch as object) });
}, [panel, x] as const);
const saved = async (page: Page) => {
  await page.click("#dashSave");
  await page.waitForSelector("#dashEdit");
};
const bar = (page: Page) => page.textContent(".togetherBar");
const count = (table: string) => `SELECT COUNT(*) AS n FROM ${table}`;
/** 共有の相手を変える（「共有…」の窓と同じ窓口。版は上がらない）。 */
const share = (page: Page, members: { kind: string; name: string; role: string }[]) => page.evaluate(async ([x, to]) => {
  const r = await fetch("mikage/dashboards/share", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: x, members: to, shared: true }) });
  if (!r.ok) throw new Error(await r.text());
}, [id, members] as const);
const SUZUKI = { kind: "user", name: "suzuki", role: "edit" };
/** 1 分を待たずに聞き直す（ページに戻ったときと同じ）。 */
const askNow = (page: Page) => page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
const EDITING = "**/mikage/dashboards/editing";
/** 共通のデータを足す・変える（「共通の指標」の画面と同じ窓口）。 */
const METRIC = "DM-0000E2E1";
const define = (page: Page, item: object) => page.evaluate(async (x) => {
  const r = await fetch("mikage/dashboards/metric-save", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: [{ kind: "data", name: "共通の記録", source: "", key: "", time: "", unit: "", digits: null, note: "", retired: false, reason: "試し", ...x }] }) });
  if (!r.ok) throw new Error(await r.text());
}, item);

beforeAll(async () => {
  browser = await chromium.launch();
  const [url, hers] = await Promise.all([start("root"), start("suzuki")]);
  [a, b, s] = await Promise.all([openPage(url), openPage(url), openPage(hers)]);
  await a.evaluate(([title, obs, img]) => {
    const d = (window as unknown as Win).__analysis.dash;
    const panel = (x: object) => ({ ...(d.blankPanel("number") as object), w: 4, h: 3, ...x });
    d.create([
      panel({ id: "p1", title: "記録の件数", text: obs }), panel({ id: "p2", title: "画像の件数", x: 4, text: img }),
      panel({ id: "p3", title: "種類ごとの件数", kind: "chart", x: 8, text: "SELECT KIND AS 種類, COUNT(*) AS 件数 FROM TBL_OBSERVATION GROUP BY KIND ORDER BY 2 DESC LIMIT 6", chart: { kind: "bar", x: "種類", ys: ["件数"], color: "" } }),
    ], [], [], { title });
  }, [TITLE, count("TBL_OBSERVATION"), count("TBL_IMAGE_CATALOG")] as const);
  await saved(a);
  id = (await state(a)).item.id;
  await share(a, [SUZUKI]);
});
afterAll(async () => {
  for (const page of [b, s]) await page?.evaluate(async (title) => {
    const v = (await (await fetch("mikage/dashboards/list")).json()) as { items: { id: string; title: string; revision: number; mine: boolean }[] };
    for (const x of v.items) if (x.mine && x.title.startsWith(title)) await fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: x.id, revision: x.revision }) });
  }, TITLE).catch(() => {});
  await fetch(`http://127.0.0.1:${Number(process.env.MOCK_PORT || 8790)}/arcgis/rest/services/Dashboards/FeatureServer/3/deleteFeatures`, { method: "POST", body: new URLSearchParams({ where: `METRIC_ID = '${METRIC}'`, f: "json" }) }).catch(() => {});
  await browser?.close();
  for (const x of servers) x.kill();
});

describe("編集中の人", () => {
  it("自分だけなら出さない。もう 1 つの画面でも編集すると、あとから始めたほうに出る。終えると消える", async () => {
    await Promise.all([a.waitForResponse(EDITING), edit(a)]);
    expect(await a.locator("#dashEditors, .togetherBar").count()).toBe(0);
    await edit(b);
    await b.waitForSelector("#dashEditors");
    expect(await b.textContent("#dashEditors")).toBe("自分の別の画面でも編集中");
    await b.click("button:has-text('やめる')");
    await b.waitForSelector("#dashEdit");
    expect(await b.locator("#dashEditors").count()).toBe(0);
    // ほかの人なら名前
    await edit(s);
    await s.waitForSelector("#dashEditors:has-text('root も編集中')");
    await askNow(a);
    await a.waitForSelector("#dashEditors:has-text('suzuki も編集中')");
    expect(await a.getAttribute("#dashEditors", "title")).toMatch(/^ほかに編集中\nsuzuki（.+ から）$/);
    await s.click("button:has-text('やめる')");
    await a.click("button:has-text('やめる')");
    await a.waitForSelector("#dashEdit");
  });
});

describe("合わせて保存", () => {
  it("別のところを変えた 2 つは、そのまま両方を残して保存し、取り込んだ変更を知らせる", async () => {
    await edit(a);
    await edit(s);
    await put(s, "p2", { title: "画像の枚数" });
    await put(s, "p4", { title: "イベントの件数", text: count("TBL_EVENT") });
    await saved(s);
    await put(a, "p1", { h: 4 });
    await a.evaluate(() => (window as unknown as Win).__analysis.dash.setLayoutProps({ refresh: 5 }));
    await saved(a);
    expect(await state(a)).toMatchObject({ item: { revision: 3 }, editing: false, dirty: false, panels: ["イベントの件数", "画像の枚数", "種類ごとの件数", "記録の件数"], refresh: 5, of: { p1: { h: 4 } } });
    expect(await bar(a)).toBe("suzuki の版 2 から取り込み: 数値「イベントの件数」を追加、数値「画像の件数」の題を「画像の枚数」に変更");
    expect(await a.textContent("#status")).toContain(`「${TITLE}」を保存（suzuki が保存した版 2 の変更も含む）`);
    // 取り込んだパネルも問う
    await a.waitForFunction(() => /^[\d,]+$/.test(document.querySelector("[data-panel=p4] .bigNumber, [data-panel=p4] [class*=number]")?.textContent?.trim() ?? ""), null).catch(() => null);
    expect(await a.evaluate(() => ((window as unknown as Win).__analysis.dash.results.value as Record<string, { state: string }>).p4?.state)).toBe("done");
    // 変更履歴（相手の版との違い。下にずれたパネルも）
    const past = await a.evaluate(async (x) => (await (await fetch(`mikage/dashboards/revisions?id=${x}`)).json()) as { items: { changes: string }[] }, id);
    expect(past.items[0].changes.split("\n")).toEqual(["suzuki の版 2 と合わせて保存", "数値「記録の件数」・数値「イベントの件数」の位置・大きさを変更", "自動更新を 5 分ごとに変更"]);
    await a.click(".togetherBar button");
    expect(await a.locator(".togetherBar").count()).toBe(0);
  });

  it("同じパネルの中身は窓で選ぶ。編集に戻っても失わない", async () => {
    await edit(a);
    await edit(b);
    await put(b, "p3", { chart: { kind: "pie", x: "種類", ys: ["件数"], color: "" } });
    await put(b, "p1", { title: "観測記録の件数" });
    await saved(b);
    await put(a, "p3", { chart: { kind: "bar", x: "種類", ys: ["件数"], color: "", opts: { orient: "h", sort: "value" } } });
    await put(a, "p5", { title: "依頼の件数", text: count("TBL_IMAGING_REQUEST") });
    await a.click("#dashSave");
    await a.waitForSelector("#dashMerge");
    expect(await a.textContent("#dashMerge h2")).toBe("別の画面の変更と合わせて保存");
    expect(await a.locator(".mergeKept li").allTextContents()).toEqual(["自分数値「依頼の件数」を追加", "別の画面数値「記録の件数」の題を「観測記録の件数」に変更"]);
    expect(await a.textContent(".mergeClash > div")).toBe("グラフ「種類ごとの件数」（両方で表示方法を変更）");
    expect(await a.locator(".mergeChoice").allTextContents()).toEqual([expect.stringMatching(/^自分のもの横棒グラフ・値の大きい順/), expect.stringMatching(/^別の画面のもの円グラフ/)]);
    await a.waitForFunction(() => document.querySelectorAll(".mergePreview canvas, .mergePreview svg.chart").length >= 2, null);
    expect(await a.locator(".mergeClash [data-state=checked][role=radio]").getAttribute("value")).toBe("mine");
    await a.click("#dashMerge button:has-text('編集に戻る')");
    expect(await state(a)).toMatchObject({ editing: true, dirty: true, of: { p3: { chart: { kind: "bar", opts: { orient: "h" } } }, p5: { title: "依頼の件数" }, p1: { title: "記録の件数" } } });
    // もう一度: 相手のものを選ぶ
    await a.click("#dashSave");
    await a.click(".mergeChoice:has-text('別の画面のもの')");
    await a.click("#mergeSave");
    await a.waitForSelector("#dashEdit");
    expect(await a.locator("#dashMerge").count()).toBe(0);
    expect(await state(a)).toMatchObject({ editing: false, of: { p3: { chart: { kind: "pie" } }, p5: { title: "依頼の件数" }, p1: { title: "観測記録の件数" } } });
    expect(await bar(a)).toContain("グラフ「種類ごとの件数」は別の画面のものを採用");
  });

  it("窓で選ぶ間にさらに保存されたら、新しい版と合わせ直す（同じところの選び方は残す）", async () => {
    await edit(a);
    await edit(b);
    await put(b, "p1", { title: "記録の数" });
    await saved(b);
    await put(a, "p1", { title: "観測の数" });
    await a.click("#dashSave");
    await a.waitForSelector("#dashMerge");
    // 別のパネルだけなら、そのまま保存できる
    await b.click("#dashEdit");
    await put(b, "p2", { title: "画像の数" });
    await saved(b);
    await a.click("#mergeSave");
    await a.waitForSelector("#dashEdit");
    expect((await state(a)).of).toMatchObject({ p1: { title: "観測の数" }, p2: { title: "画像の数" } });
  });

  it("自分の版を別のダッシュボードとして残せる", async () => {
    await edit(a);
    await edit(b);
    await put(b, "p1", { title: "甲" });
    await saved(b);
    await put(a, "p1", { title: "乙" });
    await a.click("#dashSave");
    await a.click("#mergeApart");
    await a.waitForSelector("#dashEdit");
    expect(await state(a)).toMatchObject({ item: { title: `${TITLE}（自分の版）`, revision: 1 }, editing: false, of: { p1: { title: "乙" } } });
    expect((await state(a)).item.id).not.toBe(id);
  });
});

describe("共通の指標", () => {
  it("定義が変わった分は、相手の変更とも自分の変更とも数えない", async () => {
    const [before, after] = ["SELECT KIND FROM TBL_OBSERVATION", "SELECT KIND, OBS_ID FROM TBL_OBSERVATION"];
    await define(a, { newId: METRIC, text: before });
    await edit(b);
    await b.evaluate(([shared, text]) => {
      const d = (window as unknown as Win).__analysis.dash;
      const l = d.layout.value as { data: object[] };
      d.putLayout({ ...l, data: [...l.data, { name: "共通の記録", lang: "sql", text, key: "", shared: { id: shared, revision: 1 } }] });
    }, [METRIC, before] as const);
    await saved(b);
    // b は前の定義のまま編集し、そのあとに開いた a は新しい定義で編集する
    await edit(b);
    await define(a, { id: METRIC, revision: 1, text: after });
    await a.waitForTimeout(2_100); // 前のテストで読んだ定義を使わない（shared-book.ts の KEEP の間は読み直さない）
    await edit(a);
    const data = (page: Page) => page.evaluate(() => ((window as unknown as Win).__analysis.dash.layout.value as unknown as { data: { name: string; text: string; reload?: number; shared?: { revision: number } }[] }).data.find((x) => x.name === "共通の記録")!);
    expect([(await data(a)).text, (await data(b)).text]).toEqual([after, before]);
    await put(b, "p1", { title: "丙" });
    await saved(b);
    await a.evaluate(() => {
      const d = (window as unknown as Win).__analysis.dash;
      const l = d.layout.value as { data: { name: string }[] };
      d.putLayout({ ...l, data: l.data.map((x) => (x.name === "共通の記録" ? { ...x, reload: 60 } : x)) });
    });
    await saved(a);
    expect(await data(a)).toMatchObject({ text: after, reload: 60, shared: { revision: 2 } });
    expect(await bar(a)).toMatch(/^別の画面の版 \d+ から取り込み: 数値「.+」の題を「丙」に変更$/);
  });
});

describe("答えの届かなかった自分の保存", () => {
  /** 保存を押し、書いたあとの答えだけ届かない（断られた答えは届く）。reach: false なら、頼みも届かない。 */
  const lose = async (page: Page, reach = true) => {
    const on = async (route: Route) => {
      const got = reach ? await fetchAsPage(route) : null;
      if (!got || got.ok()) await route.abort();
      else await route.fulfill({ response: got });
    };
    await page.route("**/mikage/dashboards/save", on);
    await Promise.all([page.waitForEvent("requestfailed", (r) => r.url().endsWith("/dashboards/save")), page.click("#dashSave")]);
    await page.waitForFunction(() => (window as unknown as Win).__analysis.dash.writing.value === "");
    await page.unroute("**/mikage/dashboards/save", on);
    expect((await state(page)).editing).toBe(true);
    expect(await says(page)).toContain("保存に失敗");
  };
  const says = (page: Page) => page.textContent("#status");
  const history = (page: Page) => page.evaluate(async (x) => ((await (await fetch(`mikage/dashboards/revisions?id=${x}`)).json()) as { items: { revision: number; changes: string }[] }).items, id);
  const first = async (title: string) => {
    await edit(a);
    const { revision } = (await state(a)).item;
    await put(a, "p1", { title });
    return revision;
  };

  it("もう一度押すと「自分の前の保存」と言い、版を増やさない。編集中の帯も「別の画面で」と言わない", async () => {
    const was = await first("届かない");
    await lose(a);
    await Promise.all([a.waitForResponse(EDITING), askNow(a)]);
    await a.waitForTimeout(200);
    expect(await a.locator(".togetherBar:has-text('編集中に'), #dashTakeIn").count()).toBe(0);
    await saved(a);
    expect(await says(a)).toContain(`「${TITLE}」は保存済み（自分の前の保存が、応答の未着のまま版 ${was + 1} として保存済み）`);
    expect(await a.locator(".togetherBar, #dashMerge").count()).toBe(0);
    expect(await state(a)).toMatchObject({ editing: false, dirty: false, item: { revision: was + 1 }, of: { p1: { title: "届かない" } } });
    expect((await history(a))[0].revision).toBe(was + 1);
  });

  it("同じところをさらに直してから保存しても、選ぶ窓を出さずに続きとして保存する", async () => {
    const was = await first("一度目");
    await lose(a);
    await put(a, "p1", { title: "二度目" });
    await saved(a);
    expect(await says(a)).toContain(`「${TITLE}」を保存（自分の前の保存も、応答の未着のまま版 ${was + 1} として保存済み）`);
    expect(await a.locator(".togetherBar").count()).toBe(0);
    expect(await state(a)).toMatchObject({ item: { revision: was + 2 }, of: { p1: { title: "二度目" } } });
    expect((await history(a))[0].changes).toBe("数値「一度目」の題を「二度目」に変更");
  });

  it("そのあとにほかの人も保存していたら、その人の変更だけを知らせる", async () => {
    const was = await first("三度目");
    await lose(a);
    await edit(s);
    await put(s, "p2", { title: "鈴木の題" });
    await saved(s);
    await put(a, "p1", { title: "四度目" });
    await saved(a);
    expect(await says(a)).toContain(`を保存（suzuki が保存した版 ${was + 2} の変更も含む）`);
    expect(await bar(a)).toMatch(new RegExp(`^suzuki の版 ${was + 2} から取り込み: 数値「.+」の題を「鈴木の題」に変更$`));
    expect(await state(a)).toMatchObject({ item: { revision: was + 3 }, of: { p1: { title: "四度目" }, p2: { title: "鈴木の題" } } });
  });

  it("合わせて保存の答えが届かなかったときも、もう一度押すと保存済み。ほかの人の変更は残る", async () => {
    const was = await first("五度目");
    await edit(s);
    await put(s, "p2", { title: "鈴木の題 2" });
    await saved(s);
    await lose(a);
    await saved(a);
    expect(await says(a)).toContain(`は保存済み（自分の前の保存が、応答の未着のまま版 ${was + 2} として保存済み。suzuki が保存した版 ${was + 1} の変更も含む）`);
    expect(await bar(a)).toMatch(new RegExp(`^suzuki の版 ${was + 1} から取り込み: 数値「.+」の題を「鈴木の題 2」に変更$`));
    expect(await state(a)).toMatchObject({ item: { revision: was + 2 }, of: { p1: { title: "五度目" }, p2: { title: "鈴木の題 2" } } });
  });

  it("届かなかったのが本当に保存できていなくて、別の画面が先に保存していたら、これまでどおり「別の画面で」", async () => {
    const was = await first("六度目");
    await lose(a, false);
    await edit(b);
    await put(b, "p2", { title: "別の画面の題" });
    await saved(b);
    await saved(a);
    expect(await says(a)).toContain(`を保存（別の画面で保存した版 ${was + 1} の変更も含む）`);
    expect(await state(a)).toMatchObject({ item: { revision: was + 2 }, of: { p1: { title: "六度目" }, p2: { title: "別の画面の題" } } });
  });
});

describe("編集中に先に保存された", () => {
  it("帯で知らせ、「取り込む」で今の編集に入る。そのまま保存できる", async () => {
    await edit(a);
    await put(a, "p2", { title: "自分の題" });
    await edit(b);
    await put(b, "p1", { title: "相手の題" });
    await saved(b);
    const { revision } = (await state(b)).item;
    await askNow(a);
    await a.waitForSelector("#dashTakeIn");
    expect(await bar(a)).toMatch(new RegExp(`^編集中に別の画面で版 ${revision} を保存（.+）。自分の変更は、保存のときに合わせる取り込む$`));
    await a.click("#dashTakeIn");
    await a.waitForSelector(".togetherBar:has-text('から取り込み')");
    expect(await state(a)).toMatchObject({ item: { revision }, editing: true, dirty: true, of: { p1: { title: "相手の題" }, p2: { title: "自分の題" } } });
    await saved(a);
    expect(await state(a)).toMatchObject({ item: { revision: revision + 1 }, of: { p1: { title: "相手の題" }, p2: { title: "自分の題" } } });
  });

  it("編集中に共有が外れて保存できなくなったら、別のダッシュボードとして保存できる", async () => {
    await edit(s);
    await put(s, "p1", { title: "共有された人の題" });
    await share(b, [{ ...SUZUKI, role: "view" }]);
    await s.click("#dashSave");
    await s.waitForSelector("dialog.modal:has-text('編集中に共有が変更され、保存不可')");
    await s.click("dialog.modal button:has-text('別のダッシュボードとして保存')");
    await s.waitForSelector("#dashEdit");
    const now = await state(s);
    expect(now).toMatchObject({ item: { title: `${TITLE}（自分の版）`, revision: 1, owner: "suzuki" }, of: { p1: { title: "共有された人の題" } } });
    expect(now.item.id).not.toBe(id);
  });

  it("編集中に削除されていたら、別のダッシュボードとして保存できる", async () => {
    await edit(a);
    await put(a, "p1", { title: "残す" });
    const { revision } = (await state(a)).item;
    await b.evaluate(([x, r]) => fetch("mikage/dashboards/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: x, revision: r }) }), [id, revision] as const);
    await askNow(a);
    await a.waitForSelector(".togetherBar:has-text('編集中に削除済み')");
    await a.click("#dashSave");
    await a.click("dialog.modal button:has-text('別のダッシュボードとして保存')");
    await a.waitForSelector("#dashEdit");
    expect(await state(a)).toMatchObject({ item: { revision: 1 }, of: { p1: { title: "残す" } } });
  });

  it("書き込みは MIKAGE の窓口だけ・ページのエラーなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
