// ダッシュボードの決め方（構成の読み込み・格子・共通の条件・アドレス）と、式の答えの確かめ。
import { describe, expect, it } from "vitest";
import {
  COLS, DASH_FORMAT, GAP_PX, MIN_ROW_PX, ROW_PX, affected, compact, freeSpot, hashOf, isParamName, layoutValue, moveTo, overlaps, panelFromEntry, paramsOf,
  parseHash, parseLayout, portOf, rowPx, shareUrl, titleFor, type Panel,
} from "../../src/dash/model";
import { cleanLook, hasFunction } from "../../src/dash/script";
import { selectsAll } from "../../src/sql/text";
import { autoSpec } from "../../src/ui/sql/chart-model";

const panel = (id: string, x: number, y: number, w: number, h: number, extra: Partial<Panel> = {}): Panel => ({
  id, kind: "table", title: id, x, y, w, h, lang: "sql", text: "SELECT 1", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter", build: null, ...extra,
});

describe("構成の読み込み", () => {
  it("読めないところは落として理由を残す", () => {
    const problems: string[] = [];
    const l = parseLayout({
      format: DASH_FORMAT, version: 1, refresh: 7, params: [{ name: "種類", value: "船" }, { name: "1bad", value: "x" }],
      panels: [
        { id: "a", kind: "number", title: "件数", x: 0, y: 0, w: 3, h: 2, text: "SELECT COUNT(*) AS n FROM T", number: { value: "n", unit: "件" } },
        { id: "b", kind: "pie", text: "SELECT 1" },
        { id: "a", kind: "chart", x: 20, y: 0, w: 50, h: 4, text: "SELECT K, N FROM T", chart: { kind: "bar", x: "K", ys: ["N"], color: "" }, pick: { column: "K", param: "種類" } },
        "x",
      ],
    }, problems);
    expect(problems).toEqual(["2 番目のパネルの種類が不明"]);
    expect(l.refresh).toBe(0);
    expect(l.params).toEqual([{ name: "種類", value: "船" }]);
    expect(l.panels.map((p) => p.kind)).toEqual(["number", "chart"]);
    const [n, c] = l.panels;
    expect(n.number).toEqual({ value: "n", reference: "", unit: "件" });
    // 同じ id は付け直す・幅は 12 列まで・はみ出しは中へ
    expect(c.id).not.toBe("a");
    expect([c.w, c.x]).toEqual([COLS, 0]);
    expect(c.chart).toEqual({ kind: "bar", x: "K", ys: ["N"], color: "" });
    expect(c.pick).toEqual({ column: "K", param: "種類" });
    // 上に詰めて重ならない
    expect(overlaps(n, c)).toBe(false);
  });

  it("ダッシュボード以外の JSON", () => {
    const problems: string[] = [];
    expect(parseLayout({ format: "mikage-analysis-note" }, problems).panels).toEqual([]);
    expect(problems[0]).toContain("ダッシュボードの構成以外");
    parseLayout({ format: DASH_FORMAT, version: 9 }, problems);
    expect(problems[1]).toContain("新しい版");
  });

  it("保存する値は上に詰めたもの", () => {
    const v = layoutValue({ format: DASH_FORMAT, version: 1, refresh: 5, height: "scroll", params: [], data: [], links: [], panels: [panel("a", 0, 4, 6, 2)] });
    expect(v.panels[0].y).toBe(0);
    expect(v.refresh).toBe(5);
    expect(v.height).toBe("scroll");
  });

  it("高さの決め方: 既定は画面に合わせる", () => {
    expect(parseLayout({ format: DASH_FORMAT }).height).toBe("fit");
    expect(parseLayout({ format: DASH_FORMAT, height: "scroll" }).height).toBe("scroll");
    expect(parseLayout({ format: DASH_FORMAT, height: "tall" }).height).toBe("fit");
  });
});

describe("段の高さ", () => {
  it("縦にスクロール: 決まった高さ", () => {
    expect(rowPx("scroll", 900, 30)).toBe(ROW_PX);
  });

  it("画面に合わせる: 段の数でちょうど収まる高さ", () => {
    // 10 段・間 9 つ: (800 - 8 × 9) / 10 = 72.8 → 72
    const px = rowPx("fit", 800, 10);
    expect(px).toBe(72);
    expect(px * 10 + GAP_PX * 9).toBeLessThanOrEqual(800);
    expect(rowPx("fit", 800, 0)).toBe(800);
  });

  it("画面に合わせる: 小さくなりすぎるときは下限で縦にスクロール", () => {
    expect(rowPx("fit", 400, 40)).toBe(MIN_ROW_PX);
    expect(rowPx("fit", 0, 10)).toBe(ROW_PX);
  });
});

describe("格子", () => {
  it("上に詰める（すぐ上が空いている間だけ。ほかのパネルは飛び越えない）", () => {
    const out = compact([panel("a", 0, 3, 6, 2), panel("b", 6, 9, 6, 2), panel("c", 0, 7, 12, 1)]);
    expect(out.map((p) => [p.id, p.y])).toEqual([["a", 0], ["c", 2], ["b", 3]]);
  });

  it("縦長: 下へ運んだパネルは上の空きへ飛んでいかない", () => {
    // a は右上（9〜11 列）。下の全幅のパネル c の下へ運ぶと、c の下に止まる（右上の空きへは戻らない）
    const panels = [panel("a", 9, 0, 3, 2), panel("b", 0, 0, 9, 4), panel("c", 0, 4, 12, 6)];
    const out = compact(moveTo(panels, "a", { x: 9, y: 12, w: 3, h: 2 }));
    expect(Object.fromEntries(out.map((p) => [p.id, p.y]))).toEqual({ b: 0, c: 4, a: 10 });
  });

  it("空いているところ", () => {
    expect(freeSpot([panel("a", 0, 0, 6, 2)], 6, 2)).toEqual({ x: 6, y: 0 });
    expect(freeSpot([panel("a", 0, 0, 12, 2)], 4, 2)).toEqual({ x: 0, y: 2 });
  });

  it("動かすと重なったものを押しのける", () => {
    const panels = [panel("a", 0, 0, 6, 2), panel("b", 6, 0, 6, 2), panel("c", 0, 2, 12, 2)];
    const out = moveTo(panels, "c", { x: 0, y: 0, w: 12, h: 2 });
    const at = Object.fromEntries(out.map((p) => [p.id, [p.x, p.y]]));
    expect(at).toEqual({ c: [0, 0], a: [0, 2], b: [6, 2] });
    for (const p of out) for (const q of out) if (p !== q) expect(overlaps(p, q)).toBe(false);
  });

  it("大きさを変える（12 列を超えない）", () => {
    const out = moveTo([panel("a", 6, 0, 6, 2)], "a", { x: 6, y: 0, w: 9, h: 3 });
    expect(out[0]).toMatchObject({ x: 3, w: 9, h: 3 });
  });
});

describe("共通の条件", () => {
  it("パネルの :名前 と押して絞り込みの名前（決めた値は残す）", () => {
    const panels = [
      panel("a", 0, 0, 6, 2, { text: "SELECT * FROM T WHERE K = :種類 AND D >= :日" }),
      panel("b", 0, 0, 6, 2, { lang: "sparql", text: "SELECT ?x WHERE { ?x 種類: :船 }" }),
      panel("c", 0, 0, 6, 2, { pick: { column: "S", param: "センサー" } }),
    ];
    expect(paramsOf(panels, [{ name: "日", value: "2026-01-01" }])).toEqual([{ name: "種類", value: "" }, { name: "日", value: "2026-01-01" }, { name: "センサー", value: "" }]);
    expect(affected(panels, ["種類"]).map((p) => p.id)).toEqual(["a"]);
    expect(isParamName("種類_2")).toBe(true);
    expect(isParamName("2種類")).toBe(false);
  });
});

describe("アドレス", () => {
  it("ページの中の #dashboard/<ID>?名前=値", () => {
    expect(parseHash("#dashboard/DB-ABC?%E7%A8%AE%E9%A1%9E=%E8%88%B9&bad-name=1")).toEqual({ id: "DB-ABC", values: { 種類: "船" } });
    expect(parseHash("#dashboard")).toBeNull();
    expect(parseHash("#feed")).toBeNull();
    expect(hashOf("DB-ABC", { 種類: "船", 日: "" })).toBe("#dashboard/DB-ABC?%E7%A8%AE%E9%A1%9E=%E8%88%B9");
  });

  it("共有のリンクは合言葉なし（設定ファイルの analysisPort）", () => {
    expect(shareUrl("DB-ABC")).toBe("http://127.0.0.1:47632/dashboard/DB-ABC");
    expect(shareUrl("DB-ABC", 47700, { 種類: "船" })).toBe("http://127.0.0.1:47700/dashboard/DB-ABC?%E7%A8%AE%E9%A1%9E=%E8%88%B9");
    expect(portOf({ analysisPort: 47700 })).toBe(47700);
    expect(portOf({ analysisPort: 80 })).toBe(47632);
    expect(portOf(null)).toBe(47632);
  });
});

describe("分析ノートから", () => {
  it("見せ方をそのまま", () => {
    const p = panelFromEntry({ title: "推移", lang: "sql", text: "SELECT D, N FROM T", values: {}, view: "chart", chart: { kind: "line", x: "D", ys: ["N"], color: "" }, map: [] }, "p1");
    expect(p).toMatchObject({ id: "p1", kind: "chart", title: "推移", chart: { kind: "line" }, w: 6, h: 5 });
  });

  it("結果から題を思いつく", () => {
    expect(titleFor(["活動", "件数"], [["停泊", 3]])).toBe("活動ごとの件数");
    expect(titleFor(["日", "件数"], [["2026-12-01", 3]], { kind: "line", x: "日", ys: [""], color: "" })).toBe("日ごとの件数");
    expect(titleFor(["件数"], [[42]])).toBe("件数");
    expect(titleFor(["A", "B", "C"], [["x", 1, 2]])).toBe("");
    expect(titleFor(["活動", "件数"], [])).toBe("");
  });
});

describe("式", () => {
  it("transform・style があるか", () => {
    expect(hasFunction("function style(x) { return null; }", "style")).toBe(true);
    expect(hasFunction("const transform = (rows) => rows;", "transform")).toBe(true);
    expect(hasFunction("// function style", "transform")).toBe(false);
  });

  it("答えは文字の長さを切り、数は範囲に収める（HTML にはしない）", () => {
    const look = cleanLook({ text: "<b>x</b>".repeat(100), size: 99, opacity: -1, label: 3, cells: { A: { text: "a" }, B: null } });
    expect(look?.text).toHaveLength(200);
    expect(look?.size).toBe(40);
    expect(look?.opacity).toBe(0);
    expect(look?.label).toBeUndefined();
    expect(look?.cells).toEqual({ A: { text: "a" } });
    expect(cleanLook(null)).toBeNull();
    expect(cleanLook({ nothing: 1 })).toBeNull();
  });
});

describe("形状を読む問い", () => {
  it("SELECT *（表.* も）なら形状も読む。文字列・注釈の * は数えない", () => {
    expect(selectsAll("SELECT * FROM TBL_OBSERVATION")).toBe(true);
    expect(selectsAll("select distinct o.* from TBL_OBSERVATION o")).toBe(true);
    expect(selectsAll("SELECT KIND, * FROM T")).toBe(true);
    expect(selectsAll("SELECT COUNT(*) AS N FROM T")).toBe(false);
    expect(selectsAll("SELECT A * 2 FROM T")).toBe(false);
    expect(selectsAll("SELECT '*' AS S, A FROM T -- SELECT *")).toBe(false);
  });

  it("グラフの軸を自動で選ぶとき、形状（SHAPE の WKT）は使わない", () => {
    const rows = [["POINT (139.7 35.6)", "船", 3], ["POINT (139.8 35.5)", "車", 2]];
    expect(autoSpec(["SHAPE", "種類", "件数"], rows)).toMatchObject({ kind: "bar", x: 1, ys: [2] });
    expect(autoSpec(["GEOM", "種類", "件数"], rows)).toMatchObject({ kind: "bar", x: 1, ys: [2] });
  });
});
