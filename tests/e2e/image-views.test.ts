// 表示の部品「画像と地図」（2026-12-20）: AI 結果（A16）・建物の立体（A19）・画像のクイックルック（B9）。
// MIKAGE の窓口（QGIS_SKYWATCH の analysis_server を MIKAGE なしで立てたもの）から開く。模擬サーバーのサンプル:
// AI の検出 26 件（CLASS ship・plane、設定ファイルの kinds で 船舶・航空機）と、それに重なる観測記録、
// 建物 3 棟（BLD-0001 倉庫 切妻 10 m・BLD-0002 隣の建物 箱 12 m（5 日前に高さ 9 → 12 m）・BLD-0003 格納庫 LOD3 の 3D の表）、
// 画像カタログ 6 枚。サムネイルは設定ファイルの画像カタログに一枚の PNG（どの画像も同じ）を書いて MIKAGE に読ませる。
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { notARead } from "./reads";
import { toView } from "./menu";

const DIST = join(__dirname, "..", "..", "dist", "index.html");
const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
let browser: Browser;
let page: Page;
let server: ChildProcess;
let tmp = "";
const errors: string[] = [];
const writes: string[] = [];
/** MIKAGE が返したサムネイル（mikage/feed/thumb の答えの状態）。 */
const thumbs: number[] = [];

/** 一色の PNG（w × h）。 */
function png(w: number, h: number, [r, g, b]: [number, number, number]): Buffer {
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const x of buf) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** 模擬サーバーの設定ファイルの画像カタログに、サムネイル（一枚の PNG）を書いたもの。 */
function config(): string {
  const thumb = join(tmp, "thumb.png");
  writeFileSync(thumb, png(64, 48, [255, 0, 255]));
  const out = join(tmp, "config.thumbs.jsonc");
  const code = `import json, sys\nfrom mikage.core.config import load_jsonc\nc = load_jsonc(open(sys.argv[1], encoding="utf-8-sig").read())\nfor x in c["imageCatalogs"]: x["thumbnail"] = sys.argv[3]\njson.dump(c, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)`;
  const r = spawnSync(PYTHON, ["-c", code, inject("config"), out, thumb], { cwd: DIR, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return out;
}

function start(cfg: string): Promise<string> {
  server = spawn(PYTHON, ["-m", "mikage.core.analysis_server", "--page", DIST, "--config", cfg], { cwd: DIR, stdio: ["ignore", "pipe", "inherit"] });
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

type Win = { __analysis: { S: { cfg: unknown }; dash: Record<string, { value: unknown; peek(): unknown } & ((...a: unknown[]) => unknown)> } };
type Panel = { id: string; kind: string; title: string; data: string; view?: { part: string; column?: string; opts?: Record<string, unknown> }; map?: { draw: string }[] };
const layout = () => page.evaluate(() => (window as unknown as Win).__analysis.dash.layout.value as {
  data: { name: string; text: string }[]; panels: Panel[];
});

async function addPart(id: string): Promise<void> {
  await page.click("#dashAddPanel");
  await page.click(id);
}

/** パネルの絵（canvas）の、色の数（何か描いてあるか）と、色 [r, g, b] に近い画素の数。 */
async function painted(sel: string, near?: [number, number, number]): Promise<{ colors: number; hits: number }> {
  return page.evaluate(({ sel, near }) => {
    let colors = new Set<number>();
    let hits = 0;
    for (const c of document.querySelectorAll<HTMLCanvasElement>(`${sel} canvas`)) {
      if (!c.width || !c.height) continue;
      const out = document.createElement("canvas");
      out.width = c.width;
      out.height = c.height;
      const g = out.getContext("2d")!;
      g.drawImage(c, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4 * 7) {
        if (!d[i + 3]) continue;
        colors.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
        if (near && Math.abs(d[i] - near[0]) + Math.abs(d[i + 1] - near[1]) + Math.abs(d[i + 2] - near[2]) < 40) hits++;
      }
      if (colors.size > 5000) colors = new Set([...colors].slice(0, 5000));
    }
    return { colors: colors.size, hits };
  }, { sel, near });
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "mikage-analysis-image-views-"));
  const url = await start(config());
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("request", (r) => {
    const w = notARead(r);
    if (w) writes.push(w);
  });
  page.on("response", (r) => { if (r.url().includes("/mikage/feed/thumb")) thumbs.push(r.status()); });
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as Win).__analysis?.S.cfg, null, { timeout: 60_000 });
  await toView(page, "#viewDashboard");
  await page.click("#dashNew");
}, 90_000);
afterAll(async () => {
  await browser?.close();
  server?.kill();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("AI 結果", () => {
  it("パネルを追加 ▸ 表示 ▸ AI 結果: データ「AIの検出」を足し、画像ごとの検出の数・確信度の分布", async () => {
    await addPart("#addView-ai_results");
    const box = page.locator("section[data-kind=view]:has([data-part=ai_results])");
    await box.locator("table.aiImages tbody tr").first().waitFor({ timeout: 60_000 });
    const l = await layout();
    expect(l.data.find((d) => d.name === "AIの検出")?.text).toMatch(/^SELECT \* FROM /);
    // 画像ごとの行と、検出の合計（模擬サーバーのサンプルは 6 枚・26 件。模擬サーバーはほかのテストと共有で、
    // feed.test.ts が先に新着画像を 1 枚足していると、その分だけ増える）
    const m = /検出 (\d+)・画像 (\d+)/.exec((await box.locator(".aiSummary").textContent()) ?? "");
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(26);
    expect(Number(m![2])).toBeGreaterThanOrEqual(6);
    expect(await box.locator("table.aiImages tbody tr").count()).toBeGreaterThan(0);
    expect(await box.locator("svg[aria-label^='確信度の分布']").count()).toBeGreaterThan(0);
  });

  it("同じ画像・同じモデルの前の実行は数えず、除いた件数を下に出す（ジョブ ID の列は設定ファイルの fields.jobId）", async () => {
    const box = page.locator("section[data-kind=view]:has([data-part=ai_results])");
    const counted = async () => /検出 (\d+)・画像 (\d+)/.exec((await box.locator(".aiSummary").textContent()) ?? "")?.[0];
    const before = await counted();
    expect(await box.textContent()).not.toContain("前の実行");
    const data = (await layout()).data;
    const set = (to: typeof data) => page.evaluate((d) => { (window as unknown as Win).__analysis.dash.setDataDefs(d, []); }, to);
    // どの画像も、前に同じモデルが走っていた（検出は同じ数。今の実行の後の行でも、検出日時が前なら前の実行）
    const columns = (job: string, at: string) => `SELECT IMAGE_ID, CLASS, SCORE, MODEL, ${job} AS JOB_ID, ${at} AS DETECTED_AT, SHAPE`;
    await set(data.map((d) => (d.name !== "AIの検出" ? d : {
      ...d, text: `${columns("JOB_ID", "DETECTED_AT")} FROM (${d.text}) UNION ALL ${columns("'JOB-before'", "'2020-01-01 00:00'")} FROM (${d.text})`,
    })));
    const n = /検出 (\d+)/.exec(before!)![1];
    await expect.poll(() => box.textContent(), { timeout: 30_000 }).toContain(`同じモデルの前の実行の検出 ${n} 件は対象外`);
    expect(await counted()).toBe(before);
    await set(data);
    await expect.poll(() => box.textContent(), { timeout: 30_000 }).not.toContain("前の実行");
  });

  it("観測記録のデータを足すと、照合（正検出・誤検出・見落とし、クラスは設定ファイルの kinds で種別に）とモデルの推移", async () => {
    const box = page.locator("section[data-kind=view]:has([data-part=ai_results])");
    await box.locator("#aiAddTruth").click();
    await expect.poll(async () => (await layout()).data.map((d) => d.name)).toContain("観測記録");
    await box.getByRole("radio", { name: "照合" }).click();
    await box.locator("table.aiClasses").waitFor({ timeout: 60_000 });
    // AI の ship は 船舶: 観測記録の 船舶 > 貨物船 などと重なる検出が正検出
    await expect.poll(async () => Number(/正検出 (\d+)/.exec((await box.locator(".aiSummary").textContent()) ?? "")?.[1] ?? 0), { timeout: 60_000 }).toBeGreaterThan(0);
    const classes = await box.locator("table.aiClasses tbody tr td:first-child").allTextContents();
    expect(classes).toEqual(expect.arrayContaining(["船舶", "航空機"]));
    expect(classes.some((c) => c.startsWith("船舶 > "))).toBe(true);
    expect(await box.locator("svg[aria-label^='PR カーブ']").count()).toBe(1);
    await box.getByRole("radio", { name: "モデルの推移" }).click();
    await box.locator("svg[aria-label$='の適合率・再現率・F1 の推移']").waitFor();
    expect(await box.locator("svg[aria-label$='の適合率・再現率・F1 の推移']").getAttribute("aria-label")).toContain("mock-detector-1");
  });
});

describe("建物の立体", () => {
  it("パネルを追加 ▸ 表示 ▸ 建物の立体: データ「建物」を足し、選んだ建物を立体で（屋根の形と高さ・周りの建物）", async () => {
    await addPart("#addView-building_3d");
    const l = await layout();
    expect(l.data.find((d) => d.name === "建物")?.text).toMatch(/^SELECT \* FROM /);
    const box = page.locator("section[data-kind=view]:has([data-part=building_3d])");
    const pick = box.locator("select[aria-label='対象の建物']");
    await pick.waitFor({ timeout: 60_000 });
    await pick.selectOption("BLD-0001");
    await box.locator(".b3dFrom").waitFor({ timeout: 60_000 });
    expect(await box.locator(".b3dTitle").textContent()).toMatch(/^倉庫/);
    // 軒下の開口部があるので LOD3（MIKAGE の building_shape と同じ）
    expect(await box.locator(".b3dFrom").textContent()).toBe("高さ 10 m・数値から作成（屋根の形と高さ）・LOD3");
    // WebGL が使えれば three.js、使えなければ Canvas。どちらでも絵が出る
    expect(["webgl", "canvas"]).toContain(await box.locator("div[data-engine]").getAttribute("data-engine"));
    await expect.poll(async () => (await painted("section[data-kind=view]:has([data-part=building_3d])")).colors, { timeout: 30_000 }).toBeGreaterThan(20);
    expect(await box.locator("svg[aria-label='北']").count()).toBe(1);
  });

  it("変化の前後: 台帳の変更の記録（高さ 9 → 12 m）を前と後に並べる", async () => {
    const box = page.locator("section[data-kind=view]:has([data-part=building_3d])");
    await box.locator("select[aria-label='対象の建物']").selectOption("BLD-0002");
    await expect.poll(() => box.locator(".b3dTitle").textContent(), { timeout: 60_000 }).toMatch(/^隣の建物/);
    const moments = box.locator("select[aria-label='変化の前後']");
    await expect.poll(async () => (await moments.locator("option").allTextContents()).length, { timeout: 60_000 }).toBeGreaterThan(1);
    expect((await moments.locator("option").allTextContents()).slice(1).some((t) => t.includes("高さ"))).toBe(true);
    await moments.selectOption("0");
    await expect.poll(() => box.locator(".b3dStage").allTextContents()).toEqual([expect.stringMatching(/^前（.+ より前）$/), expect.stringMatching(/^後（.+）$/)]);
    await moments.selectOption("-1");
    await expect.poll(() => box.locator(".b3dStage").count()).toBe(0);
  });

  it("LOD3（3D の表の面と開口部）を Canvas で描く", async () => {
    const l = await layout();
    const id = l.panels.find((p) => p.view?.part === "building_3d")!.id;
    await page.evaluate((id) => {
      const d = (window as unknown as Win).__analysis.dash;
      const p = (d.layout.value as { panels: Panel[] }).panels.find((x) => x.id === id)!;
      d.putPanel({ ...p, view: { ...p.view, opts: { ...(p.view?.opts ?? {}), engine: "canvas" } } });
    }, id);
    const box = page.locator(`section[data-panel=${id}]`);
    await box.locator("select[aria-label='対象の建物']").selectOption("BLD-0003");
    await expect.poll(() => box.locator(".b3dFrom").textContent(), { timeout: 60_000 }).toMatch(/^高さ .+ m・3D の表（.+）・LOD3$/);
    expect(await box.locator("div[data-engine]").getAttribute("data-engine")).toBe("canvas");
    await expect.poll(async () => (await painted(`section[data-panel=${id}]`)).colors, { timeout: 30_000 }).toBeGreaterThan(20);
  });
});

describe("建物の立体（読み直し）", () => {
  it("「更新」で 3D の表と開口部も読み直す（選んだ建物はそのまま）", async () => {
    const asked: string[] = [];
    const url = await page.evaluate(() => (window as unknown as { __analysis: { sql: { tables: { value: { kind: string; url: string }[] } } } })
      .__analysis.sql.tables.value.find((t) => t.kind === "TBL_BUILDING_3D")!.url);
    const note = (r: { url(): string }) => { if (r.url().startsWith(`${url}/query`)) asked.push(r.url()); };
    page.on("request", note);
    await page.evaluate(() => (window as unknown as Win).__analysis.dash.runAll());
    await expect.poll(() => asked.length, { timeout: 60_000 }).toBeGreaterThan(0);
    page.off("request", note);
    const box = page.locator("section[data-kind=view]:has([data-part=building_3d])");
    expect(await box.locator("select[aria-label='対象の建物']").inputValue()).toBe("BLD-0003");
    await expect.poll(() => box.locator(".b3dFrom").textContent(), { timeout: 60_000 }).toMatch(/3D の表/);
  });
});

describe("画像のクイックルック", () => {
  it("パネルを追加 ▸ MIKAGE ▸ 画像のクイックルック: データ「画像」の画像の範囲に、MIKAGE が読んだサムネイルを貼る", async () => {
    await addPart("#addQuicklook");
    const l = await layout();
    const ql = l.panels.find((p) => p.title === "画像のクイックルック")!;
    expect(ql.kind).toBe("map");
    expect(ql.map?.[0].draw).toBe("quicklook");
    expect(l.data.find((d) => d.name === ql.data)?.text).toMatch(/^SELECT \* FROM /);
    // 画像カタログの画像（6 枚以上。ほかの試験が足した画像も）のサムネイルを MIKAGE が返す
    await expect.poll(() => thumbs.filter((s) => s === 200).length, { timeout: 60_000 }).toBeGreaterThanOrEqual(6);
    expect(thumbs.every((s) => s === 200)).toBe(true);
    // 地図にサムネイルの色（マゼンタ）が出る
    await expect.poll(async () => (await painted(`section[data-panel=${ql.id}]`, [255, 0, 255])).hits, { timeout: 30_000 }).toBeGreaterThan(20);
  });

  it("3D マップでは、地面に貼る", async () => {
    const l = await layout();
    const ql = l.panels.find((p) => p.title === "画像のクイックルック")!;
    await page.evaluate(([p, data]) => (window as unknown as Win).__analysis.dash.create([p], data), [{ ...ql, id: "ql3", kind: "map3d", x: 0, y: 0, map3d: {} }, l.data] as [unknown, unknown]);
    await expect.poll(async () => (await painted("section[data-panel=ql3]", [255, 0, 255])).hits, { timeout: 40_000 }).toBeGreaterThan(20);
    expect(await page.locator("section[data-panel=ql3] .layerNote").count()).toBe(0);
  });

  it("読むだけ・ページの誤りなし", () => {
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});
