// 同時に編集したダッシュボードを合わせる決まり（2026-12-23 tsudo「全部作る」）: 元・自分・相手の 3 つ → 残す変更と、選ぶところ。
import { describe, expect, it } from "vitest";
import { type Side, clashWhy, clashWords, decide, mergeVersions } from "../../src/dash/merge";
import { type Layout, type Panel, MAX_DATA, parseLayout } from "../../src/dash/model";
import { type Version, describeChanges, even } from "../../src/dash/revisions";

type Raw = Record<string, unknown>;
const panel = (id: string, x: Raw = {}): Raw => ({ id, kind: "table", title: id, x: 0, y: 0, w: 4, h: 3, lang: "sql", text: "SELECT 1", ...x });
const data = (name: string, text = "SELECT 1"): Raw => ({ name, lang: "sql", text, key: "" });
const version = (l: Raw = {}, x: Partial<Version> = {}): Version => ({
  title: "港の週のまとめ", description: "", shared: true,
  layout: parseLayout({ format: "mikage-dashboard", version: 1, refresh: 0, height: "fit", params: [], data: [], links: [], panels: [], ...l }), ...x,
});
const [A, B, C] = [panel("a"), panel("b", { x: 4 }), panel("c", { x: 8 })];
const base = version({ panels: [A, B, C] });
const at = (l: Layout, id: string): Panel => l.panels.find((p) => p.id === id)!;
const ids = (l: Layout) => l.panels.map((p) => p.id).sort().join("");
/** 選んだとおりの版（どの選ぶところも同じ側に）。 */
const picked = (m: ReturnType<typeof mergeVersions>, side: Side = "mine") => decide(m, Object.fromEntries(m.clashes.map((c) => [c.key, side]))).version;

describe("選ばずに合わせられるもの", () => {
  it("別のパネル・別の設定は、両方を残す", () => {
    const mine = version({ panels: [{ ...A, text: "SELECT 2" }, B, C, panel("new", { y: 3 })], refresh: 5 }, { title: "港の月のまとめ" });
    const theirs = version({ panels: [A, { ...B, title: "港ごと" }], theme: "dark", data: [data("観測")] }, { description: "毎朝" });
    const m = mergeVersions(base, mine, theirs);
    expect(m.clashes).toEqual([]);
    expect(m.kept.mine).toEqual(["題名を「港の週のまとめ」から「港の月のまとめ」に変更", "表「new」を追加", "表「a」の問いを変更", "自動更新を 5 分ごとに変更"]);
    expect(m.kept.theirs).toEqual(["説明を追加", "表「c」を削除", "表「b」の題を「港ごと」に変更", "データ「観測」を追加", "明るさを「暗い」に変更"]);
    const { version: v, over, notes } = decide(m);
    expect([v.title, v.description, v.shared, over, notes]).toEqual(["港の月のまとめ", "毎朝", true, "", []]);
    expect([ids(v.layout), at(v.layout, "a").text, at(v.layout, "b").title, v.layout.refresh, v.layout.theme, v.layout.data.length]).toEqual(["abnew", "SELECT 2", "港ごと", 5, "dark", 1]);
  });

  it("機密区分: 片方だけが上げたなら残す。両方が別の区分にしたなら選ぶ", () => {
    const [two, three] = [version({ level: "機密性2" }), version({ level: "機密性3" })];
    expect(decide(mergeVersions(version(), version({ refresh: 5 }), three)).version.layout).toMatchObject({ refresh: 5, level: "機密性3" });
    expect(mergeVersions(version(), two, three).clashes.map((c) => [c.key, c.name, clashWords(c, "mine"), clashWords(c, "theirs")])).toEqual([["set:level", "機密区分", "機密性2", "機密性3"]]);
  });

  it("ページの時刻の欄と、パネルの連動は別の変更として合わせる", () => {
    const m = mergeVersions(base, version({ panels: [{ ...A, clock: true }, B, C] }), version({ panels: [A, B, C], clockBar: true }));
    expect(m).toMatchObject({ clashes: [], kept: { mine: ["表「a」のページの時刻との連動を変更"], theirs: ["ページの時刻の欄を表示"] } });
    const { layout } = decide(m).version;
    expect([at(layout, "a").clock, layout.clockBar]).toEqual([true, true]);
  });

  it("同じ変更・片方だけの変更・変更なし", () => {
    const twice = version({ panels: [{ ...A, title: "一覧" }, B, C] });
    expect(mergeVersions(base, twice, twice)).toMatchObject({ clashes: [], moved: [] });
    expect(even(decide(mergeVersions(base, twice, base)).version.layout)).toEqual(even(twice.layout));
    expect(even(decide(mergeVersions(base, base, twice)).version.layout)).toEqual(even(twice.layout));
    expect(mergeVersions(base, base, base).kept).toEqual({ mine: [], theirs: [] });
  });

  it("同じパネルでも、片方が位置・もう片方が中身なら両方を残す", () => {
    const m = mergeVersions(base, version({ panels: [{ ...A, h: 6 }, B, C] }), version({ panels: [{ ...A, text: "SELECT 9" }, B, C] }));
    expect(m.clashes).toEqual([]);
    expect(at(decide(m).version.layout, "a")).toMatchObject({ h: 6, text: "SELECT 9" });
  });

  it("両方が動かしたパネルは自分の位置に。重なりは下へずれる", () => {
    const m = mergeVersions(base, version({ panels: [{ ...A, w: 6 }, { ...B, x: 6, w: 3 }, { ...C, x: 9, w: 3 }] }), version({ panels: [{ ...A, h: 5 }, B, C] }));
    expect([m.clashes.length, m.moved]).toEqual([0, ["表「a」"]]);
    expect(m.kept.theirs).toEqual([]);
    expect(at(decide(m).version.layout, "a")).toMatchObject({ w: 6, h: 3 });
    // 自分は b を右へ広げ、相手は c の位置に新しいパネル
    const both = decide(mergeVersions(base, version({ panels: [A, { ...B, w: 8 }, { ...C, y: 3 }] }), version({ panels: [A, B, { ...C, y: 3 }, panel("n", { x: 8 })] }))).version.layout.panels;
    for (const p of both) for (const q of both) if (p !== q) expect(p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h, `${p.id}・${q.id}`).toBe(false);
  });

  it("片方が削除・もう片方は動かしただけなら、削除", () => {
    const m = mergeVersions(base, version({ panels: [{ ...A, h: 7 }, B, C] }), version({ panels: [B, C] }));
    expect([m.clashes.length, ids(decide(m).version.layout)]).toEqual([0, "bc"]);
    expect(m.kept).toEqual({ mine: [], theirs: ["表「a」を削除"] });
  });

  it("画面の見た目・大きさは中の 1 つずつを合わせる", () => {
    const b = version({ look: { bg: "#ffffff" } });
    const m = mergeVersions(b, version({ look: { bg: "#ffffff", gap: 4 }, size: { rowH: 40 } }), version({ look: { bg: "#eeeeee" }, size: { width: 1200 } }));
    const l = decide(m).version.layout;
    expect(m.clashes).toEqual([]);
    expect(l.look).toMatchObject({ bg: "#eeeeee" });
    expect(Object.keys(l.size ?? {}).sort()).toEqual(Object.keys({ ...version({ size: { rowH: 40 } }).layout.size, ...version({ size: { width: 1200 } }).layout.size }).sort());
  });

  it("あとで足した知らない設定も落とさない", () => {
    const more = (l: Version, x: Raw): Version => ({ ...l, layout: { ...l.layout, ...x } as Layout });
    // parseLayout が知らない項目は落とすので、合わせる前の並びだけを見る
    expect(mergeVersions(base, more(base, { fromFuture: 1 }), base).clashes).toEqual([]);
  });
});

describe("どちらかを選ぶもの", () => {
  it("同じパネルの中身を両方が変えた: 位置は合わせたまま、中身だけを選ぶ", () => {
    const mine = version({ panels: [{ ...A, h: 6, text: "SELECT 2" }, B, C] });
    const theirs = version({ panels: [{ ...A, title: "一覧", note: "見方" }, B, { ...C, title: "港" }] });
    const m = mergeVersions(base, mine, theirs);
    expect(m.clashes.map((c) => [c.key, c.name, clashWhy(c), clashWords(c, "mine")])).toEqual([["panels:a", "表「a」", "自分は問いを変更、相手は題・説明を変更", "表"]]);
    expect(m.kept).toEqual({ mine: ["表「a」の位置・大きさを変更"], theirs: ["表「c」の題を「港」に変更"] });
    expect(at(picked(m).layout, "a")).toMatchObject({ h: 6, text: "SELECT 2", title: "a" });
    expect(at(picked(m, "theirs").layout, "a")).toMatchObject({ h: 6, text: "SELECT 1", title: "一覧", note: "見方" });
    // 選んでいないところは自分のもの
    expect(decide(m).version).toEqual(picked(m));
  });

  it("片方が削除・もう片方が中身を変えた", () => {
    const m = mergeVersions(base, version({ panels: [B, C] }), version({ panels: [{ ...A, text: "SELECT 2" }, B, C] }));
    expect(m.clashes.map((c) => [c.name, clashWhy(c), clashWords(c, "mine")])).toEqual([["表「a」", "自分は削除、相手は問いを変更", "削除"]]);
    expect([ids(picked(m).layout), ids(picked(m, "theirs").layout)]).toEqual(["bc", "abc"]);
    const back = mergeVersions(base, version({ panels: [{ ...A, text: "SELECT 2" }, B, C] }), version({ panels: [B, C] }));
    expect([ids(picked(back).layout), ids(picked(back, "theirs").layout)]).toEqual(["abc", "bc"]);
  });

  it("題名・説明・見せる相手・ほかの設定", () => {
    const m = mergeVersions(version({ refresh: 1, period: "7d" }), version({ refresh: 5, period: "30d" }, { title: "甲" }), version({ refresh: 0, period: "90d", theme: "dark" }, { title: "乙" }));
    expect(m.clashes.map((c) => [c.key, c.name, clashWords(c, "mine"), clashWords(c, "theirs")])).toEqual(expect.arrayContaining([
      ["item:title", "題名", "甲", "乙"], ["set:refresh", "自動更新", "5 分ごと", "なし"], ["set:period", "期間の初期値", "直近 30 日", "直近 90 日"]]));
    expect(m.clashes).toHaveLength(3);
    expect(m.kept).toEqual({ mine: [], theirs: ["明るさを「暗い」に変更"] });
    expect(picked(m, "theirs")).toMatchObject({ title: "乙", layout: { refresh: 0, period: "90d", theme: "dark" } });
  });

  it("データ・指標・条件の組・共通の条件・知らせ", () => {
    const p = panel("p", { text: "SELECT * FROM T WHERE K = :港" });
    const alert = (value: string): Raw => ({ id: "k1", panel: "p", column: "n", op: ">", value: Number(value), level: "warn", text: "" });
    const of = (n: string): Version => version({
      panels: [p], data: [data("観測", `SELECT ${n}`)], metrics: [{ name: "件数", expr: `COUNT(${n})` }], bookmarks: [{ name: "先週", values: { 港: n }, sels: [] }], params: [{ name: "港", value: `港${n}` }], alerts: [alert(n)],
    });
    const m = mergeVersions(of("1"), of("2"), of("3"));
    const names = m.clashes.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["データ「観測」", "指標「件数」", "条件の組「先週」", "表「p」の通知"]));
    // 保存のときの値がはじめの値になるだけの共通の条件は、選ばせずに自分の値
    expect([m.clashes.length, m.own]).toEqual([4, ["港"]]);
    expect(clashWords(m.clashes.find((c) => c.at === "data")!, "theirs")).toBe("SELECT 3");
    expect(m.kept).toEqual({ mine: ["共通の条件「港」の初期値を変更"], theirs: [] });
    expect(picked(m, "theirs").layout).toEqual({ ...even(of("3").layout), params: [{ name: "港", value: "港2" }] });
    expect(picked(m).layout).toEqual(even(of("2").layout));
  });
});

describe("仕上げ", () => {
  it("片方が消したデータ・指標も、残るパネルが使えば残す", () => {
    const b = version({ panels: [A], data: [data("観測"), data("画像")], links: [{ from: "観測", fromColumn: "id", to: "画像", toColumn: "id" }], metrics: [{ name: "件数", expr: "COUNT(*)" }] });
    const gone = version({ panels: [A] });
    const uses = version({ ...b.layout, panels: [A, panel("n", { y: 3, data: "観測", text: "SELECT 指標(件数) AS n FROM 観測" })] } as unknown as Raw);
    const used = decide(mergeVersions(b, uses, gone));
    expect(used.version.layout.data.map((d) => d.name)).toEqual(["観測"]);
    expect(used.version.layout.links).toEqual([]);
    expect(used.notes).toContain("データ「観測」は、使用するパネルがあるため保持");
    // 使うパネルがなければ、消したまま
    expect(decide(mergeVersions(b, b, gone)).version.layout.data).toEqual([]);
  });

  it("つなぐ列は、足したものを足し、外したものを外す", () => {
    const three = [data("甲"), data("乙"), data("丙")];
    const link = (from: string, to: string) => ({ from, fromColumn: "id", to, toColumn: "id" });
    const of = (...links: Raw[]) => version({ data: three, links });
    const l = decide(mergeVersions(of(link("甲", "乙")), of(link("甲", "乙"), link("乙", "丙")), of())).version.layout.links;
    expect(l).toEqual([link("乙", "丙")]);
  });

  it("上限を超えるときは、理由を返す", () => {
    const many = (head: string) => version({ data: Array.from({ length: MAX_DATA - 2 }, (_, i) => data(`${head}${i}`)) });
    expect(decide(mergeVersions(version(), many("甲"), many("乙"))).over).toBe(`合わせるとデータが ${(MAX_DATA - 2) * 2} 個（上限 ${MAX_DATA}）`);
  });

  it("変更履歴の文は、相手の版との違い", () => {
    const m = mergeVersions(base, version({ panels: [{ ...A, text: "SELECT 2" }, B, C] }), version({ panels: [A, { ...B, title: "港" }, C] }));
    expect(describeChanges(version({ panels: [A, { ...B, title: "港" }, C] }), decide(m).version)).toEqual(["表「a」の問いを変更"]);
  });
});
