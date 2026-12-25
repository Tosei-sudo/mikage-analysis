// テンプレートの一覧（場面ごとの見出し・検索・見取り図）と、場面ごとのテンプレートの作り: 表がそろったとき・足りないときの両方で、保存の形を通り、
// パネルが重ならず 12 列に収まり、データ・つなぐ列・タブの先が決まっている。
import { describe, expect, it } from "vitest";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { COLS, MAX_DATA, MAX_LAYERS, type Panel, compact, docked, layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import { INPUT_PARTS } from "../../src/dash/inputs";
import { VIEW_PARTS } from "../../src/dash/views";
import { Resolver, type TableInfo, type Template, missing } from "../../src/dash/templates";
import { ALL_TEMPLATES, TEMPLATE_BOOK, TEMPLATE_GROUPS, planOf, searchTemplates } from "../../src/dash/templates-book";

const table = (kind: string): TableInfo => {
  const fields = (SCHEMA.tables as Record<string, { fields: { name: string; role?: string | null }[] }>)[kind]?.fields ?? [];
  return { name: kind, kind, roles: {}, columns: [{ name: "OBJECTID" }, { name: "SHAPE" }, ...fields.map((f) => ({ name: f.name }))] };
};
const everything = Object.keys(SCHEMA.tables).map(table);

const overlap = (a: Panel, b: Panel) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function check(t: Template, r: Resolver, name: string): void {
  const m = t.make(r);
  const problems: string[] = [];
  const l = parseLayout(layoutValue({ ...newLayout(), data: m.data, links: m.links, panels: m.panels, period: m.period }), problems);
  expect(problems, name).toEqual([]);
  expect(l.panels.map((p) => p.id).sort(), name).toEqual(m.panels.map((p) => p.id).sort());
  expect(l.data.map((d) => d.name), name).toEqual(m.data.map((d) => d.name));
  expect(m.data.length, name).toBeLessThanOrEqual(MAX_DATA);
  expect(l.links.length, name).toBe(m.links.length);
  expect(new Set(m.panels.map((p) => p.id)).size, name).toBe(m.panels.length);
  const names = new Set(m.data.map((d) => d.name));
  for (const x of m.links) expect(names.has(x.from) && names.has(x.to), `${name} ${x.from} – ${x.to}`).toBe(true);
  const grid = m.panels.filter((p) => !docked(p));
  for (const p of m.panels) {
    const at = `${name} ${p.id}`;
    if (p.data) {
      expect(names.has(p.data), at).toBe(true);
      expect(p.text, at).not.toBe("");
    }
    // 自分の問いのないパネルは、入力・表示の部品だけ
    if (!p.text && p.kind !== "text") expect(["input", "view"], at).toContain(p.kind);
    if (p.kind === "input") expect(INPUT_PARTS.map((x) => x.id), at).toContain(p.input?.part);
    if (p.kind === "view") expect(VIEW_PARTS.map((x) => x.id), at).toContain(p.view?.part);
    if (p.stack) expect(grid.map((x) => x.id), at).toContain(p.stack);
    expect(p.layers?.length ?? 0, at).toBeLessThanOrEqual(MAX_LAYERS);
    for (const y of p.layers ?? []) if (y.data) expect(names.has(y.data), `${at}~${y.id}`).toBe(true);
    expect(p.x + p.w, at).toBeLessThanOrEqual(COLS);
  }
  grid.forEach((a, i) => { for (const b of grid.slice(i + 1)) expect(overlap(a, b), `${name}: ${a.title} と ${b.title} が重なる`).toBe(false); });
  // 上に詰めても動かない（決めた並びのまま出る）
  const spots = (ps: Panel[]) => Object.fromEntries(ps.filter((p) => !docked(p)).map((p) => [p.id, [p.x, p.y]]));
  expect(spots(compact(m.panels)), name).toEqual(spots(grid));
}

describe("テンプレートの一覧", () => {
  it("どのテンプレートも 1 つの見出しの下に 1 回だけ（名前も重ならない）", () => {
    expect(TEMPLATE_GROUPS.map(([, l]) => l)).toEqual(["現場の作業", "撮像計画", "観測と分析", "品質と報告"]);
    expect(new Set(ALL_TEMPLATES.map((t) => t.id)).size).toBe(ALL_TEMPLATES.length);
    expect(new Set(ALL_TEMPLATES.map((t) => t.title)).size).toBe(ALL_TEMPLATES.length);
    // はじめからある 13 個もすべて
    for (const id of ["observations", "images", "done", "areas", "lastSeen", "freshness", "satellites", "mine", "captureRate", "featureUse", "training", "alertCheck", "adoption"]) {
      expect(ALL_TEMPLATES.map((t) => t.id)).toContain(id);
    }
  });
  it("検索: 名前・説明・中の部品・見出しで（空白で区切ってすべて、ひらがな・カタカナ・全角・半角を問わない）", () => {
    const ids = (s: string) => searchTemplates(s).flatMap((g) => g.list.map((t) => t.id));
    expect(ids("")).toEqual(ALL_TEMPLATES.map((t) => t.id));
    expect(ids("引き継ぎ")).toEqual(["shift"]);
    expect(ids("いべんと たいむらいん")).toContain("eventDesk");
    expect(ids("対象物の流れ")).toContain("recordCheck");
    expect(ids("現場の作業")).toEqual(expect.arrayContaining(TEMPLATE_BOOK.work.map((t) => t.id)));
    expect(ids("ＴＬＥ")).toEqual(["satellites"]);
    expect(ids("３ｄ").sort()).toEqual(["areaSheet", "buildingState", "eventDesk", "satellites"]);
    expect(ids("そんなものはない")).toEqual([]);
  });
  it("見取り図: 格子のパネルと同じ数の箱が、段の中に", () => {
    for (const t of ALL_TEMPLATES) {
      const plan = planOf(t);
      expect(plan.boxes.length, t.id).toBeGreaterThan(1);
      for (const b of plan.boxes) expect(b.y + b.h <= plan.rows && b.x + b.w <= COLS, `${t.id} ${b.title}`).toBe(true);
    }
    const plan = planOf(ALL_TEMPLATES.find((t) => t.id === "workbench")!);
    expect(plan.boxes.map((b) => b.tone)).toEqual(["view", "map", "input", "list", "input"]);
    expect(plan.top).toBe(2);
  });
});

describe("テンプレートの作り", () => {
  it("表がすべてあるとき・要る表だけのとき・あれば使う表を 1 つずつ抜いたとき", () => {
    for (const t of ALL_TEMPLATES) {
      expect(missing(t, new Resolver(everything)), t.id).toBe("");
      check(t, new Resolver(everything), t.id);
      const only = new Resolver(t.needs.map(table));
      expect(missing(t, only), t.id).toBe("");
      check(t, only, `${t.id}（要る表だけ）`);
      for (const k of t.uses ?? []) check(t, new Resolver(everything.filter((x) => x.kind !== k)), `${t.id}（${k} なし）`);
    }
  });
  it("表がそろわなければ、足りない表を理由に", () => {
    const work = Object.fromEntries(TEMPLATE_BOOK.work.map((t) => [t.id, t]));
    expect(missing(work.eventDesk, new Resolver([table("TBL_OBSERVATION")]))).toBe("設定ファイルに TBL_EVENT なし");
    expect(missing(work.workbench, new Resolver([table("TBL_IMAGE_CATALOG")]))).toBe("設定ファイルに TBL_OBSERVATION なし");
  });
  it("3D マップのタブ: 平面の地図と同じ問い・色・レイヤー。建物は建物台帳があるときだけ", () => {
    const at = (id: string, r: Resolver) => ALL_TEMPLATES.find((t) => t.id === id)!.make(r).panels;
    const all = new Resolver(everything);
    for (const id of ["buildingState", "eventDesk"]) {
      const solid = at(id, all).find((p) => p.kind === "map3d")!;
      const flat = at(id, all).find((p) => p.id === solid.stack)!;
      expect(flat.kind, id).toBe("map");
      expect([solid.data, solid.link, solid.text, solid.map, solid.layers], id).toEqual([flat.data, flat.link, flat.text, flat.map, flat.layers]);
      expect(solid.map3d, id).toEqual({ buildings: true });
    }
    const none = new Resolver(everything.filter((x) => x.kind !== "TBL_BUILDING"));
    for (const id of ["areaSheet", "eventDesk"]) expect(at(id, none).find((p) => p.kind === "map3d")!.map3d, id).toEqual({});
  });
  it("画像カタログは要る列だけ・期間つき（すべての列・全期間を読まない）", () => {
    const m = TEMPLATE_BOOK.work.find((t) => t.id === "workbench")!.make(new Resolver(everything));
    const img = m.data.find((d) => d.name === "画像")!;
    expect(img.text).toBe('SELECT "OBJECTID", "IMAGE_ID", "ACQUIRED_AT", "SENSOR", "OFF_NADIR", "SHAPE" FROM TBL_IMAGE_CATALOG');
    expect([img.time, m.period]).toEqual(["ACQUIRED_AT", "7d"]);
  });
});
