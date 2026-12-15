// SPARQL: 問いに出てくる名前から読む表を決め、RDF にして Oxigraph（ワーカー）で問う。例・つながりで数える・CONSTRUCT → 図と Turtle・取消・誤り。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

const PAGE = pathToFileURL(join(__dirname, "..", "..", "dist", "index.html")).href;
let browser: Browser;
let page: Page;
const errors: string[] = [];
const queries: string[] = [];
const outside: string[] = [];

interface Outcome { error: string; columns: string[] | null; rows: unknown[][] | null; reads: [string, number, string][] | null; loaded: number | null }
type Win = { __analysis: { sql: Record<string, { value: unknown }>; S: Record<string, any> } };
const outcome = () => page.evaluate(() => {
  const s = (window as unknown as Win).__analysis.sql;
  const r = s.result.value as { columns: string[]; rows: unknown[][]; reads: [string, number, string][]; loaded?: number } | null;
  return { error: s.error.value as string, columns: r?.columns ?? null, rows: r?.rows ?? null, reads: r?.reads ?? null, loaded: r?.loaded ?? null } as Outcome;
});
const idle = () => page.waitForFunction(() => !((window as unknown as Win).__analysis.sql.running.value as boolean), null, { timeout: 60_000 });

async function go(): Promise<Outcome> {
  queries.length = 0;
  await page.click(".sqlBar button.primary");
  await page.waitForTimeout(100);
  await idle();
  return outcome();
}
async function run(text: string): Promise<Outcome> {
  await page.fill(".editor textarea", text);
  return go();
}
async function example(i: number): Promise<Outcome> {
  await page.click(`.sqlNav .example >> nth=${i}`);
  return go();
}

beforeAll(async () => {
  browser = await chromium.launch({ args: ["--disable-web-security"] });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    if (!/^(file|data|blob):|^http:\/\/127\.0\.0\.1:/.test(r.url())) outside.push(r.url());
    if (/\/(FeatureServer|MapServer)\/\d+\/query/.test(r.url())) queries.push(decodeURIComponent(`${r.url()}&${r.postData() ?? ""}`.replace(/\+/g, " ")));
  });
  await page.goto(PAGE);
  await page.setInputFiles("#configInput", inject("config"));
  await page.waitForFunction(() => !(document.getElementById("search") as HTMLInputElement).disabled, null, { timeout: 60_000 });
  await page.waitForFunction(() => document.getElementById("progress")!.classList.contains("hidden"), null, { timeout: 60_000 });
  await page.click("#viewSql");
  await page.click(".sqlBar button:has-text('SPARQL')");
});
afterAll(async () => { await browser?.close(); });

describe("SPARQL", () => {
  it("左に種類・関係・例が並び、最初の例が入っている", async () => {
    const nav = (await page.textContent(".sqlNav")) ?? "";
    expect(nav).toContain("種類:観測記録");
    expect(nav).toContain("関係:上位");
    expect(await page.$$(".sqlNav .example")).not.toHaveLength(0);
    expect(await page.inputValue(".editor textarea")).toContain("種類:組織");
  });

  it("例: 組織ごとの対象物の数を、要る表と列だけ読んで数える", async () => {
    const r = await example(0);
    expect(r.error).toBe("");
    expect(r.columns).toEqual(["組織", "名前", "対象物の数"]);
    const names = r.reads!.map(([n]) => n);
    expect(names).toContain("TBL_ORGANIZATION");
    expect(names).toContain("TBL_ORG_LINK");
    expect(names).not.toContain("TBL_IMAGE_CATALOG"); // 問いに出てこない表は読まない
    expect(r.reads!.every(([, , note]) => /列 \d+\/\d+/.test(note))).toBe(true);
    expect(queries.filter((q) => q.includes("outFields=")).every((q) => !q.includes("outFields=*"))).toBe(true);
    expect(r.loaded!).toBeGreaterThan(0);
    expect(await page.textContent(".results .reads summary")).toMatch(/RDF [\d,]+ トリプル/);
  });

  it("例: 対象物ごとの観測記録の数（数は数、日時は日時で返る）", async () => {
    const r = await example(2);
    expect(r.error).toBe("");
    expect(r.columns).toEqual(["対象物", "名前", "記録の数", "最後"]);
    expect(r.rows!.length).toBeGreaterThan(0);
    expect(String(r.rows![0][0])).toMatch(/^対象物:/);
    expect(typeof r.rows![0][2]).toBe("number");
    expect(String(r.rows![0][3])).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  });

  it("例: 関係:上位+ で何段もたどる", async () => {
    const r = await example(1);
    expect(r.error).toBe("");
    expect(r.rows!.length).toBeGreaterThan(0);
    expect(Number(r.rows![0][2])).toBeGreaterThan(1);
  });

  it("どの例も誤りなく動く", async () => {
    const n = (await page.$$(".sqlNav .example")).length;
    for (let i = 0; i < n; i++) expect((await example(i)).error).toBe("");
  });

  it("読み込み計画: 読む理由（種類・関係）と読む列を見せる", async () => {
    await page.click(".sqlNav .example >> nth=0");
    await page.click(".sqlBar button:has-text('読み込み計画')");
    const plan = await page.waitForSelector("dialog pre.plan");
    const text = (await plan.textContent()) ?? "";
    expect(text).toContain("読む理由: 種類:組織");
    expect(text).toMatch(/読む列: \d+ \/ \d+/);
    await page.click("dialog button:has-text('閉じる')");
    expect(await idle()).toBeTruthy();
  });

  it("誤り: 書き方の誤りは書いた行で、書き込みは送る前に断る", async () => {
    let r = await run("SELECT ?x\nWHERE { ?x a 種類:地域 ");
    expect(r.error).toMatch(/^SPARQL の書き方に誤り（2 行/);
    r = await run("INSERT DATA { 地域:a 関係:上位 地域:b }");
    expect(r.error).toContain("読み取り");
    expect(queries).toHaveLength(0);
    r = await run("SELECT * WHERE { SERVICE <http://example.com/sparql> { ?s ?p ?o } }");
    expect(r.error).not.toBe("");
    expect(queries).toHaveLength(0);
  });

  it("つながりで数える: 起点・関係・相手を選ぶと SPARQL ができて数える", async () => {
    await page.click(".sqlBar button:has-text('簡易集計')");
    await page.click(".seg.sub button:has-text('つながりで集計')");
    await page.selectOption(".builder select >> nth=0", "org");
    const steps = await page.$$eval(".builder select", (s) => [...(s[1] as HTMLSelectElement).options].map((o) => o.textContent ?? ""));
    const up = steps.findIndex((t) => t.startsWith("関係:上位 →"));
    expect(up).toBeGreaterThan(0);
    await page.selectOption(".builder select >> nth=1", String(up - 1));
    expect(await page.textContent(".builder pre")).toContain("?起点 関係:上位 ?相手");
    const r = await go();
    expect(r.error).toBe("");
    expect(r.columns).toEqual(["起点", "名前", "数"]);
    expect(r.rows!.length).toBeGreaterThan(0);
    await page.click(".sqlBar button:has-text('SPARQL')");
    expect(await page.inputValue(".editor textarea")).toContain("関係:上位"); // 「SPARQL」で書き足せる
  });

  it("CONSTRUCT: Turtle で保存し、ネットワーク図に関係の線で出す", async () => {
    const text = "CONSTRUCT { ?下 関係:上位 ?上 . ?下 rdfs:label ?名前 }\nWHERE { ?下 a 種類:組織 ; 関係:上位 ?上 ; rdfs:label ?名前 }";
    const r = await run(text);
    expect(r.error).toBe("");
    expect(r.columns).toEqual(["主語", "述語", "目的語"]);
    const [file] = await Promise.all([page.waitForEvent("download"), page.click(".resBar button:has-text('Turtle で保存')")]);
    const ttl = readFileSync((await file.path())!, "utf8");
    expect(ttl.charCodeAt(0)).not.toBe(0xfeff); // Turtle には BOM を付けない
    expect(ttl).toContain("@prefix 組織: <urn:mikage:組織:> .");
    expect(ttl).toContain("関係:上位 組織:");
    await page.click(".resBar button:has-text('ネットワーク図に表示')");
    await page.waitForTimeout(300);
    expect(await page.isVisible("#graphView")).toBe(true);
    const g = await page.evaluate(() => {
      const S = (window as unknown as Win).__analysis.S;
      const ups = [...S.edges.values()].filter((e: any) => e.a.startsWith("org|") && e.b.startsWith("org|") && e.labels.has("上位"));
      return { drawn: S.view.nodes.filter((v: any) => v.kind === "org").length, counts: ups.map((e: any) => e.labels.get("上位")), zoom: S.cam.k };
    });
    expect(g.drawn).toBeGreaterThanOrEqual(2);
    expect(g.counts.every((c: number) => c === 1)).toBe(true); // 図にもうある線は数えなおさない
    expect(g.zoom).toBeGreaterThan(0.1);
    await page.click("#viewSql");
  });

  it("取消: 重い問いをワーカーごと止め、次の問いはまた動く", async () => {
    await page.fill(".editor textarea", "SELECT (COUNT(*) AS ?n) WHERE { ?a ?p ?b . ?c ?q ?d . ?e ?r ?f }");
    await page.click(".sqlBar button.primary");
    await page.waitForFunction(() => document.querySelector(".sqlBar")?.textContent?.includes("取消"), null, { timeout: 30_000 });
    await page.waitForFunction(() => ((window as unknown as Win).__analysis.sql.progress.value as string).includes("SPARQL を実行"), null, { timeout: 30_000 });
    await page.click(".sqlBar button:has-text('取消')");
    await idle();
    expect((await outcome()).error).toBe("取消");
    const r = await example(2);
    expect(r.error).toBe("");
    expect(r.rows!.length).toBeGreaterThan(0);
  });

  it("外の URL を読まず、ページの誤りもない", () => {
    expect(outside).toEqual([]);
    expect(errors).toEqual([]);
  });
});
