// ダッシュボードの変更履歴（2026-12-23 tsudo「4つとも作る」）の決まり: 前の版との差を文に。
import { describe, expect, it } from "vitest";
import { newCross } from "../../src/dash/cross";
import { newFacet } from "../../src/dash/facet";
import { type Layout, type Panel, builtPanel, layoutValue, parseLayout } from "../../src/dash/model";
import { type Version, changesText, describeChanges } from "../../src/dash/revisions";

const panel = (id: string, x: Record<string, unknown> = {}) => ({ id, kind: "table", title: id, x: 0, y: 0, w: 4, h: 3, lang: "sql", text: "SELECT 1", ...x });
const layoutOf = (x: Record<string, unknown> = {}): Layout => parseLayout({ format: "mikage-dashboard", version: 1, refresh: 0, height: "fit", params: [], data: [], links: [], panels: [], ...x });
const version = (l: Layout, x: Partial<Version> = {}): Version => ({ title: "港の週のまとめ", description: "", shared: true, layout: l, ...x });
const diff = (a: Record<string, unknown>, b: Record<string, unknown>, x: Partial<Version> = {}) => describeChanges(version(layoutOf(a)), version(layoutOf(b), x));

describe("変更履歴の文", () => {
  it("新しいもの・変えていないもの（書き方が違っても同じ）", () => {
    expect(describeChanges(null, version(layoutOf()))).toEqual(["新しく作成"]);
    const l = layoutOf({ panels: [panel("一覧"), panel("件数", { kind: "number", x: 4 })], data: [{ name: "観測", lang: "sql", text: "SELECT 1", key: "" }] });
    // 保存して読み直したもの（キーの並びが違う・undefined のキー）
    const back = JSON.parse(JSON.stringify(layoutValue(l))) as Layout;
    const turned = { ...Object.fromEntries(Object.entries(back).reverse()), theme: undefined } as unknown as Layout;
    expect(describeChanges(version(l), version(turned))).toEqual(["変更なし（保存のみ）"]);
  });

  it("題名・説明・見せる相手", () => {
    expect(diff({}, {}, { title: "港の月のまとめ", description: "毎朝", shared: false })).toEqual(["題名を「港の週のまとめ」から「港の月のまとめ」に変更", "説明を追加", "全員の一覧から外し、自分のみに変更"]);
  });

  it("パネルの追加・削除・題・種類・中身", () => {
    const a = { panels: [panel("p1", { title: "依頼の一覧" }), panel("p2", { title: "件数", x: 4 }), panel("p3", { title: "", kind: "text", x: 8, body: "a" })] };
    expect(diff(a, { panels: [...a.panels.slice(1), panel("p4", { title: "港ごと", kind: "number", y: 3 })] })).toEqual(expect.arrayContaining(["数値「港ごと」を追加", "表「依頼の一覧」を削除"]));
    const [p1, p2, p3] = a.panels;
    expect(diff(a, { panels: [{ ...p1, title: "撮像依頼" }, p2, { ...p3, body: "b", note: "見方" }] })).toEqual(["表「依頼の一覧」の題を「撮像依頼」に変更", expect.stringMatching(/^文字（題なし）の(内容・説明|説明・内容)を変更$/)]);
    expect(diff(a, { panels: [p1, { ...p2, kind: "number" }, p3] })).toContain("数値「件数」の種類を表から数値に変更");
    expect(diff(a, { panels: [{ ...p1, text: "SELECT 2", script: "const style = () => ({});", rules: [{ column: "n", op: ">", value: "1", color: "#ff0000" }] }, p2, p3] })).toEqual(["表「依頼の一覧」の問い・式・色のルールを変更"]);
  });

  it("クロス集計表と「分けて並べる」（作った問いの違いは言わない）", () => {
    const cross = builtPanel({ ...panel("c", { kind: "cross", text: "", data: "観測", title: "種別 × 地名" }), cross: { ...newCross(), rows: [{ column: "種別", time: "" }] } } as unknown as Panel);
    const next = builtPanel({ ...cross, cross: { ...cross.cross!, rows: [{ column: "地名", time: "" }] } } as Panel);
    expect(next.text).not.toBe(cross.text);
    expect(diff({ panels: [cross] }, { panels: [next] })).toEqual(["クロス集計表「種別 × 地名」の集計の設定を変更"]);
    const chart = panel("g", { kind: "chart", title: "推移", chart: { kind: "line", x: "", ys: [], color: "" } }) as unknown as Panel;
    expect(diff({ panels: [chart] }, { panels: [{ ...chart, facet: newFacet("地名") }] })).toEqual(["グラフ「推移」の分けて並べる欄を変更"]);
  });

  it("位置・大きさ: 2 枚までは名前、多ければ枚数", () => {
    const ps = ["a", "b", "c"].map((t, i) => panel(t, { x: i * 4 }));
    expect(diff({ panels: ps }, { panels: [{ ...ps[0], h: 5 }, ps[1], ps[2]] })).toEqual(["表「a」の位置・大きさを変更"]);
    expect(diff({ panels: ps }, { panels: ps.map((p) => ({ ...p, h: 6 })) })).toEqual(["パネル 3 枚の位置・大きさを変更"]);
  });

  it("データ・条件・画面の設定", () => {
    const d = (name: string, text = "SELECT 1") => ({ name, lang: "sql", text, key: "" });
    expect(diff({ data: [d("観測"), d("画像")] }, { data: [d("観測", "SELECT 2"), d("依頼")] })).toEqual(["データ「依頼」を追加", "データ「画像」を削除", "データ「観測」を変更"]);
    const p = panel("p", { text: "SELECT * FROM T WHERE K = :港" });
    expect(diff({ panels: [p], params: [{ name: "港", value: "" }] }, { panels: [p], params: [{ name: "港", value: "千葉港" }] })).toEqual(["共通の条件「港」の初期値を変更"]);
    expect(diff({ splash: "案内" }, { refresh: 5, height: "scroll", theme: "dark", period: "30d", use: "wall" })).toEqual([
      "期間の初期値を「直近 30 日」に変更", "自動更新を 5 分ごとに変更", "高さを「縦にスクロール」に変更", "明るさを「暗い」に変更", "開いたときの案内を削除", "使い方を「大画面」に変更"]);
    expect(diff({ period: "30d", refresh: 5 }, {})).toEqual(["期間の切り替えを解除", "自動更新を解除"]);
    // ページの時刻（欄・パネルごとの連動・選んだ行で動かす・データの NOW()）
    expect(diff({}, { clockBar: true, timebar: { step: "day", ms: 1000, cumulative: false } })).toEqual(["期間の再生を追加", "ページの時刻の欄を表示"]);
    expect(diff({ clockBar: true }, {})).toEqual(["ページの時刻の欄を非表示"]);
    expect(diff({ panels: [p] }, { panels: [{ ...p, clock: true, clockFrom: "ACQ_TIME" }] })).toEqual(["表「p」のページの時刻との連動・選択した行でページの時刻を変更する設定を変更"]);
    expect(diff({ data: [d("観測")] }, { data: [{ ...d("観測"), clock: true }] })).toEqual(["データ「観測」を変更"]);
  });

  it("長すぎる題・多すぎる変更は縮める（表は 2000 文字まで）", () => {
    const many = Array.from({ length: 60 }, (_x, i) => `${"長".repeat(50)}${i}`);
    const text = changesText(many);
    expect(text.length).toBeLessThan(2000);
    expect(text.split("\n")).toHaveLength(31);
    expect(text.endsWith("ほか 30 件")).toBe(true);
    expect(changesText(["a", "b"])).toBe("a\nb");
    const [line] = diff({}, { panels: [panel("p", { title: "題".repeat(100) }) as unknown as Panel] });
    expect(line.length).toBeLessThan(60);
  });
});
