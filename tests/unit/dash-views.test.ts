// ダッシュボードの表示の部品: パネルの読み書き（部品・対象の列・見え方）、部品の一覧の決まり、「パネルを追加」に出すもの、
// 表示の窓口（mikage/view/<部品>/…）への頼み方（JSON・絵・断られたとき）、見るだけ（MIKAGE に書かない）。
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MIKAGE_GONE, READING_MS } from "../../src/core/mikage";
import { DASH_FORMAT, DASH_VERSION, MAX_VIEW_OPTS, MIKAGE_VIEWS, PANEL_KINDS, layoutValue, parseLayout, type Panel } from "../../src/dash/model";
import {
  VIEW_GROUPS, VIEW_PARTS, ViewError, dataNameOf, loadViewState, offeredViews, viewBlob, viewCall, viewState, viewStateError, viewUrl, type ViewPart,
} from "../../src/dash/views";
import { INPUT_PARTS } from "../../src/dash/inputs";

const panel = (p: Partial<Panel>): Partial<Panel> => ({ id: "p1", kind: "view", title: "", x: 0, y: 0, w: 6, h: 7, lang: "sql", text: "", ...p });
const layout = (panels: Partial<Panel>[]) => parseLayout({ format: DASH_FORMAT, version: DASH_VERSION, panels });

describe("表示のパネル", () => {
  it("部品・対象の列・見え方を読み、残す（部品の名前は英小文字・数字・_、見え方は JSON のまま）", () => {
    const l = layout([
      panel({ id: "a", view: { part: "sky", column: "SAT_NAME", opts: { days: 3, sats: ["A", "B"], how: { night: true } } } }),
      panel({ id: "b", view: { part: "Bad Name", opts: [] } as never }),
      panel({ id: "c" }),
      panel({ id: "d", view: { part: "sky", opts: {} } }),
    ]);
    expect(l.panels.map((p) => p.view)).toEqual([
      { part: "sky", column: "SAT_NAME", opts: { days: 3, sats: ["A", "B"], how: { night: true } } }, { part: "" }, { part: "" }, { part: "sky" },
    ]);
    expect(layoutValue(l).panels[0].view).toEqual(l.panels[0].view);
    // 表示のパネルでなければ持たない
    expect(layout([panel({ kind: "table", view: { part: "sky" } })]).panels[0].view).toBeUndefined();
  });
  it("見え方が大きすぎれば落とす（部品は既定の見え方で出す）", () => {
    const big = { text: "x".repeat(MAX_VIEW_OPTS) };
    expect(layout([panel({ view: { part: "sky", opts: big } })]).panels[0].view).toEqual({ part: "sky" });
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(layout([panel({ view: { part: "sky", opts: loop } })]).panels[0].view).toEqual({ part: "sky" });
  });
  it("汎用の「パネルを追加」には出さない（MIKAGE の部品）", () => {
    expect(MIKAGE_VIEWS.has("view")).toBe(true);
    expect(PANEL_KINDS.find(([k]) => k === "view")?.[1]).toBe("表示（MIKAGE）");
  });
});

describe("部品の一覧", () => {
  it("1 行 1 つ（名前が重ならない・MIKAGE の名前の決まり・見出しのどれか・大きさ）", () => {
    const ids = VIEW_PARTS.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    const groups = new Set(VIEW_GROUPS.map(([g]) => g));
    for (const x of VIEW_PARTS) {
      expect(x.id).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
      expect(groups.has(x.group), x.id).toBe(true);
      expect(x.label && x.hint, x.id).toBeTruthy();
      expect(x.size[0] >= 2 && x.size[0] <= 24 && x.size[1] >= 2, x.id).toBe(true);
    }
  });
  it("対象の表を読むデータの名前は、保存して開き直しても残る（名前に使えない字を除く）", () => {
    expect(dataNameOf("AI の検出")).toBe("AIの検出");
    for (const t of [...VIEW_PARTS, ...INPUT_PARTS].flatMap((x) => (x.target ? [x.target] : []))) {
      const name = dataNameOf(t.word);
      const l = parseLayout({ format: DASH_FORMAT, version: DASH_VERSION, panels: [panel({ data: name, view: { part: "sky" } })], data: [{ name, lang: "sql", text: "SELECT 1", key: "" }] });
      expect([l.data.map((d) => d.name), l.panels[0].data], t.word).toEqual([[name], name]);
    }
  });
  it("見出しの順に、MIKAGE に聞く部品は窓口があるときだけ（部品のない見出しは出さない）", () => {
    const part = (id: string, group: ViewPart["group"], mikage: boolean): ViewPart => ({ id, label: id, hint: id, group, size: [4, 4], mikage, target: null });
    const parts = [part("chips", "obs", true), part("sky", "plan", false), part("tiles", "image", true), part("cloud", "plan", true)];
    expect(offeredViews(true, parts).map((g) => [g.group, g.parts.map((x) => x.id)])).toEqual([["plan", ["sky", "cloud"]], ["image", ["tiles"]], ["obs", ["chips"]]]);
    expect(offeredViews(false, parts).map((g) => [g.label, g.parts.map((x) => x.id)])).toEqual([["撮像計画", ["sky"]]]);
  });
  it("MIKAGE に聞く部品は MIKAGE の PARTS にもある（MIKAGE があれば）", () => {
    const dir = process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH");
    const init = join(dir, "mikage", "core", "dash_views", "__init__.py");
    if (!existsSync(init)) return;
    const text = readFileSync(init, "utf-8");
    const block = text.slice(text.indexOf("PARTS"), text.indexOf("\n)", text.indexOf("PARTS")));
    const mikageParts = [...block.matchAll(/^\s*"([a-z0-9_]+)",/gm)].map((m) => m[1]);
    // ページが聞く部品が MIKAGE にあれば足りる。MIKAGE にだけある部品（MIKAGE の PR を先に入れ、ページの PR がまだのとき）はかまわない
    expect(mikageParts.length).toBeGreaterThan(0);
    expect(VIEW_PARTS.filter((x) => x.mikage).map((x) => x.id).filter((id) => !mikageParts.includes(id))).toEqual([]);
  });
});

describe("表示の窓口", () => {
  const answers: { url: string; init?: RequestInit }[] = [];
  const reply = (status: number, body: string, type = "application/json") => new Response(body, { status, headers: { "Content-Type": type } });
  const stub = (make: () => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    answers.push({ url, init });
    return make();
  }));
  afterEach(() => {
    vi.unstubAllGlobals();
    answers.length = 0;
  });

  it("アドレス: 部品・道・問い（空の値は付けない）", () => {
    expect(viewUrl("sky", "/chart", { sat: "衛星 1", days: 3, on: true, none: "", nil: null })).toBe("mikage/view/sky/chart?sat=%E8%A1%9B%E6%98%9F+1&days=3&on=true");
    expect(viewUrl("a b", "x.png")).toBe("mikage/view/a%20b/x.png");
  });
  it("JSON: body なしは GET、ありは POST（ブラウザに残さない）", async () => {
    stub(() => reply(200, JSON.stringify({ ok: 1 })));
    expect(await viewCall("sky", "now", undefined, { at: 5 })).toEqual({ ok: 1 });
    expect(await viewCall("chips", "make", { ids: [1, 2] })).toEqual({ ok: 1 });
    expect(answers[0]).toEqual({ url: "mikage/view/sky/now?at=5", init: { cache: "no-store" } });
    expect(answers[1].url).toBe("mikage/view/chips/make");
    expect(answers[1].init?.method).toBe("POST");
    expect(answers[1].init?.body).toBe(JSON.stringify({ ids: [1, 2] }));
  });
  it("絵: バイト列のまま", async () => {
    stub(() => reply(200, "PNGDATA", "image/png"));
    const b = await viewBlob("tiles", "1/2/3.png", { look: "強調" });
    expect(b.type).toBe("image/png");
    expect(await b.text()).toBe("PNGDATA");
    expect(answers[0].url).toBe("mikage/view/tiles/1/2/3.png?look=%E5%BC%B7%E8%AA%BF");
  });
  it("断られたら MIKAGE の理由、窓口がないときは MIKAGE の更新の案内、届かないときは接続不可", async () => {
    stub(() => reply(400, JSON.stringify({ error: { code: 400, message: "設定ファイルに forecast なし" } })));
    await expect(viewCall("cloud", "now")).rejects.toThrow(new ViewError("設定ファイルに forecast なし"));
    stub(() => reply(404, JSON.stringify({ error: { code: 404, message: "ない" } })));
    await expect(viewBlob("tiles", "x.png")).rejects.toThrow("この MIKAGE にない機能");
    stub(() => reply(404, JSON.stringify({ error: { code: 404, message: "この MIKAGE はダッシュボードの表示の部品を出さない" } })));
    await expect(viewCall("sky", "now")).rejects.toThrow("表示の部品を出さない");
    stub(() => reply(502, "<html>"));
    await expect(viewCall("sky", "now")).rejects.toThrow("MIKAGE から応答なし（502）");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(viewCall("sky", "now")).rejects.toThrow(new ViewError(MIKAGE_GONE));
  });
  it("窓口の様子は 1 回だけ聞き、聞けなければ理由", async () => {
    stub(() => reply(200, JSON.stringify({ problem: "", parts: { sky: { label: "天空図", ok: true, why: "" } } })));
    await loadViewState();
    await loadViewState();
    expect(answers.map((a) => a.url)).toEqual(["mikage/view/state"]);
    expect(viewState.peek()?.parts.sky.label).toBe("天空図");
    stub(() => reply(400, JSON.stringify({ error: { message: "設定ファイルなし" } })));
    await loadViewState(true);
    expect(viewStateError.peek()).toBe("設定ファイルなし");
  });
  it("MIKAGE が設定ファイルを読み込み中なら、読み終えるまで聞き直す", async () => {
    vi.useFakeTimers();
    try {
      const why = "MIKAGE が設定ファイルを読み込み中（しばらく待って更新）";
      stub(() => (answers.length < 3 ? reply(200, JSON.stringify({ problem: why, parts: { sky: { label: "天空図", ok: false, why } } })) : reply(200, JSON.stringify({ problem: "", parts: { sky: { label: "天空図", ok: true, why: "" } } }))));
      await loadViewState(true);
      expect(viewState.peek()?.parts.sky.ok).toBe(false);
      await vi.advanceTimersByTimeAsync(READING_MS * 5);
      expect([answers.length, viewState.peek()?.parts.sky.ok]).toEqual([3, true]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("見るだけ", () => {
  const root = join(__dirname, "..", "..", "src");
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|js)$/.test(n) ? [p] : [];
  });
  it("mikage/view へ送るのは views.ts だけ（部品は call・blob で）", () => {
    for (const f of files(root)) {
      if (f.endsWith(join("dash", "views.ts"))) continue;
      expect(readFileSync(f, "utf-8"), f).not.toMatch(/["'`]mikage\/view/);
    }
  });
  it("表示の部品は入力の窓口を使わない（書き込みは入力の部品だけ）", () => {
    const dir = join(root, "dash", "views");
    const mine = [join(root, "dash", "views.ts"), join(root, "dash", "ViewPanels.tsx"), ...(existsSync(dir) ? files(dir) : [])];
    for (const f of mine) expect(readFileSync(f, "utf-8"), f).not.toMatch(/input-api|inputCall|afterWrite/);
  });
});
