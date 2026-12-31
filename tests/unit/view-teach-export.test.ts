// 表示の部品「AI教師データの書き出し」: 観測記録のデータ → 画像の一覧（在の記録の数・大分類）、選択と検索での絞り込み、
// 選んだ画像の足し引き、MIKAGE への頼みの分け方、ZIP の中のファイル名、終わったあとの言葉。テンプレートの問い。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import SCHEMA from "../../src/schema/mikage-schema.json";
import { setZone } from "../../src/core/zone";
import { DataStore } from "../../src/dash/data";
import { ALL_TEMPLATES } from "../../src/dash/templates-book";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { VIEW_PARTS } from "../../src/dash/views";
import { AT_ONCE, askBody, chunks, fileNames, shownImages, summaryOf, teachImages, withTicks } from "../../src/dash/views/teach-export";
import { setSqlite } from "../../src/sql/engine";

beforeAll(async () => {
  setZone("jst");
  setSqlite(await sqlite3InitModule());
});

const COLS = ["OBS_ID", "OBJECT_ID", "KIND", "IMAGE_ID", "IMAGE_NAME", "IMAGE_TIME", "SATELLITE", "PRESENT", "UNSEEN_REASON", "DELETED_AT"];
const row = (id: string, image: string, kind: string, day: string, more: { sat?: string; present?: number; unseen?: string; deleted?: string; name?: string | null } = {}) => [
  id, `T-${id}`, kind, image, more.name === undefined ? `${image}.tif` : more.name, `${day} 10:00:00`, more.sat ?? "OPT-X1", more.unseen ? null : more.present ?? 1, more.unseen ?? null, more.deleted ?? null,
];
const ROWS = [
  row("1", "A", "船舶 > 貨物船", "2026-12-01"), row("2", "A", "船舶 > 支援船", "2026-12-01"), row("3", "A", "航空機", "2026-12-01"),
  row("4", "A", "船舶", "2026-12-01", { present: 0 }), row("5", "A", "船舶", "2026-12-01", { unseen: "雲" }),
  row("6", "B", "車両", "2026-12-03", { sat: "SAR-Y 1", name: null }), row("7", "C", "船舶", "2026-12-02", { present: 0 }),
  row("8", "D", "船舶", "2026-12-04", { deleted: "2026-12-05 00:00:00" }), row("9", "", "船舶", "2026-12-04"),
];

describe("画像の一覧", () => {
  it("画像ごとに、在の記録の数（消失・不可・削除・画像のない記録は数えない）。新しい順、名前がなければ ID", () => {
    const { images, kinds, problem } = teachImages(COLS, ROWS, "IMAGE_ID");
    expect(problem).toBe("");
    expect(images.map((x) => [x.id, x.name, x.satellite, x.count])).toEqual([["B", "B", "SAR-Y 1", 1], ["C", "C.tif", "OPT-X1", 0], ["A", "A.tif", "OPT-X1", 3]]);
    expect(kinds).toEqual(["船舶", "航空機", "車両"]);
  });
  it("観測記録でないデータは、理由を言う", () => {
    expect(teachImages(COLS, ROWS, "").problem).toContain("画像 ID の列なし");
    expect(teachImages(["IMAGE_ID", "KIND"], [["A", "船舶"]], "IMAGE_ID").problem).toContain("在不在");
  });
  it("ほかのパネルの選択に合う記録のある画像だけ。検索は画像名・衛星（全角・大文字を問わない）", () => {
    const { images } = teachImages(COLS, ROWS, "IMAGE_ID");
    const ids = (hits: Map<string, number> | null, search = "") => shownImages(images, hits, search).map((x) => x.id);
    expect(ids(null)).toEqual(["B", "C", "A"]);
    expect(ids(new Map([["A", 2]]))).toEqual(["A"]);
    expect(ids(null, "ｓａｒ-y")).toEqual(["B"]);
    expect(ids(null, "opt a.TIF")).toEqual(["A"]);
    expect(ids(new Map(), "")).toEqual([]);
  });
  it("絞り込みを変えても、選んだ画像は残る（足し引き）", () => {
    const one = withTicks(new Set(), ["A", "C"], true);
    const two = withTicks(one, ["B"], true);
    expect([...two]).toEqual(["A", "C", "B"]);
    expect([...withTicks(two, ["A", "X"], false)]).toEqual(["C", "B"]);
    expect([...one]).toEqual(["A", "C"]);
  });
});

describe("MIKAGE への頼みと ZIP", () => {
  it("何枚かずつ頼む。種別は 1 つの大分類かすべて", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(AT_ONCE).toBeLessThanOrEqual(20); // MIKAGE の 1 回の上限（teach_export.MOST）
    expect(askBody(["A"], "", false)).toEqual({ images: ["A"], kinds: [], measuredOnly: false });
    expect(askBody(["A"], "船舶", true)).toEqual({ images: ["A"], kinds: ["船舶"], measuredOnly: true });
  });
  it("ファイル名は画像名の拡張子の前（同じ名前は番号、使えない字は _、長い名前も切らない）", () => {
    expect(fileNames(["A.tif", "a.TIFF", "B.v2", "x/y:z.ntf", "", "S1A_IW.SAFE"])).toEqual(["A.geojson", "a_2.geojson", "B.v2.geojson", "x_y_z.geojson", "無題.geojson", "S1A_IW.SAFE.geojson"]);
    const long = "K".repeat(120);
    expect(fileNames([`${long}.tif`])).toEqual([`${long}.geojson`]);
  });
  it("終わったあとの言葉: 書いた数・書かない記録の理由・書けなかった画像", () => {
    const s = summaryOf([
      { id: "A", name: "A.tif", why: "", text: "{}", count: 3, skipped: { 消失: 1, 不可: 1 }, moved: true, unplaced: 0, unlooked: 2, note: "" },
      { id: "B", name: "B.tif", why: "", text: "{}", count: 0, skipped: { 不可: 4 }, moved: false, unplaced: 0, unlooked: 0, note: "" },
      { id: "C", name: "C.tif", why: "C のファイルが見つからない" },
    ]);
    expect([s.images, s.records, s.failed]).toEqual([2, 3, [{ name: "C.tif", why: "C のファイルが見つからない" }]]);
    expect(s.notes).toEqual([
      "書き出しの対象外の記録: 不可 5 件・消失 1 件", "記録 0 件の画像 1 枚（対象のない画像として保存）", "位置合わせをした画像 1 枚（座標は生画像の画素）",
      "点検で自動継続の記録（人が個別に見ていない）2 件（ai_continuation の値で判別し、学習から除外可能）",
    ]);
  });
});

describe("部品とテンプレート", () => {
  it("部品は観測記録のデータを使い、一覧は自分で出す", () => {
    expect(VIEW_PARTS.find((x) => x.id === "teach_export")).toMatchObject({ mikage: true, group: "obs", target: { kind: "TBL_OBSERVATION", scope: true } });
  });
  const table = (kind: string): TableInfo => ({
    name: kind, kind, roles: {},
    columns: [{ name: "OBJECTID" }, { name: "SHAPE" }, ...(SCHEMA.tables as unknown as Record<string, { fields: { name: string }[] }>)[kind].fields.map((f) => ({ name: f.name }))],
  });
  it("テンプレート: 分類体系のツリー・衛星のツリー・画像の一覧・押した画像。種別ごとの数は在の記録だけ", () => {
    const m = ALL_TEMPLATES.find((t) => t.id === "teachData")!.make(new Resolver(Object.keys(SCHEMA.tables).map(table)));
    expect(m.panels.map((p) => [p.title, p.kind, p.selector?.mode ?? p.view?.part ?? ""])).toEqual([
      ["分類体系", "selector", "taxonomy"], ["衛星", "selector", "satellite"], ["観測記録のある画像", "view", "teach_export"], ["押した画像", "view", "image_view"],
      ["種別ごとの記録（在）", "chart", ""],
    ]);
    expect(m.panels.slice(0, 2).map((p) => p.selector!.column)).toEqual(["KIND", "SATELLITE"]);
    expect(m.panels[3].view!.column).toBe("IMAGE_ID");
    const s = new DataStore();
    s.load("観測記録", { columns: COLS, cut: false, rows: ROWS as (string | number | null)[][] });
    expect(s.run(m.panels[4].text, {}).rows.sort()).toEqual([["船舶 > 貨物船", 1], ["船舶 > 支援船", 1], ["航空機", 1], ["船舶", 2], ["車両", 1]].sort());
  });
});
