// 機密区分: 行の区分での引き上げ・保存するものに付ける区分・印（MIKAGE との一致は tests/compare/classification.test.ts）。
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { levelFor } from "../../src/core/audit";
import { NONE, classificationOf, current, levelName, levelNamed, levelOf, markedName, rowLabel, usedAll, usedOf, usedTables, type Classification } from "../../src/core/classification";
import { sqlTables } from "../../src/sql/tables";
import { DASH_FORMAT, DASH_VERSION, layoutValue, parseLayout, type Layout } from "../../src/dash/model";
import { describeChanges } from "../../src/dash/revisions";
import { chartDeck, pptxBytes, tableDeck } from "../../src/export/pptx";

const SETTINGS = {
  levels: [{ name: "公開" }, { name: "機密性1", mark: "【機1】", color: "#1d4ed8" }, { name: "機密性2", mark: "【機2】", color: "#c2410c", note: "複製・転送は許可制" }, { name: "機密性3", mark: "【機3】" }],
  default: "機密性1", tables: { TBL_OBSERVATION: "機密性2", TBL_IMAGE_CATALOG: "機密性2", TBL_SATELLITE: "公開" },
};
function use(value: unknown): Classification {
  const problems: string[] = [];
  current.value = classificationOf(value, problems);
  expect(problems).toEqual([]);
  return current.value;
}
afterEach(() => { current.value = NONE; });

/** 読んだ表（SECURITY_LEVEL の列に values）。 */
const read = (name: string, values: unknown[], role = true) => ({
  table: { name, kind: name, roles: (role ? { securityLevel: "SECURITY_LEVEL" } : {}) as Record<string, string> },
  columns: [{ name: "OBS_ID" }, { name: "security_level" }], rows: values.map((v, i) => [i, v]),
});
const nameOf = (...reads: ReturnType<typeof read>[]) => levelOf(usedOf(reads))?.name;

describe("使った表と行の区分", () => {
  it("観測記録は、読んだ行のうちいちばん高い区分。表の区分より下げない", () => {
    use(SETTINGS);
    expect(nameOf(read("TBL_OBSERVATION", ["", null]))).toBe("機密性2");
    expect(nameOf(read("TBL_OBSERVATION", ["公開", "機密性1"]))).toBe("機密性2");
    expect(nameOf(read("TBL_OBSERVATION", ["", "機密性３"]))).toBe("機密性3");
    // 一覧にない名前はいちばん高い区分
    expect(nameOf(read("TBL_OBSERVATION", ["極秘"]))).toBe("機密性3");
  });

  it("画像カタログは連携元の値のまま（表の区分より低いこともある）。空の行は表の区分", () => {
    use(SETTINGS);
    expect(nameOf(read("TBL_IMAGE_CATALOG", ["公開", "機密性1"]))).toBe("機密性1");
    expect(nameOf(read("TBL_IMAGE_CATALOG", ["公開", ""]))).toBe("機密性2");
    expect(nameOf(read("TBL_IMAGE_CATALOG", []))).toBe("機密性2");
  });

  it("外部のカタログの値は、設定ファイルの読み替えで区分の名前に（値のない画像は default）", () => {
    use(SETTINGS);
    const words = { values: { S: "機密性3", "1": "公開" }, default: "機密性1" };
    const of = (values: unknown[], role = true) => {
      const r = read("TBL_IMAGE_CATALOG", values, role);
      const table = { ...r.table, words };
      return nameOf({ ...r, table, rows: r.rows.map(([i, v]) => [i, rowLabel(table)?.say(v) ?? v]) } as typeof r);
    };
    expect(of([1, "公開"])).toBe("公開");
    expect(of([1, null])).toBe("機密性1");
    expect(of([1, "ｓ"])).toBe("機密性3");
    // 読み替えにも一覧にもない値はいちばん高い区分
    expect(of(["U"])).toBe("機密性3");
    // 区分の列のないカタログは、どの画像も default。読んだ行がなければ表の区分
    expect(of(["", ""], false)).toBe("機密性1");
    expect(of([], false)).toBe("機密性2");
    // 列があるのに読んでいないときは、低く見せない
    const r = read("TBL_IMAGE_CATALOG", ["公開"]);
    expect(nameOf({ ...r, table: { ...r.table, words }, columns: [{ name: "IMG_ID" }, { name: "URL" }] } as typeof r)).toBe("機密性2");
  });

  it("カタログの値が、別の区分の名前と同じ文字でも、読み替えは 1 度だけ", () => {
    use(SETTINGS);
    const table = { name: "TBL_IMAGE_CATALOG", kind: "TBL_IMAGE_CATALOG", roles: { securityLevel: "SECURITY_LEVEL" }, words: { values: { 機密性1: "機密性2", 機密性2: "機密性3" }, default: "" } };
    const said = rowLabel(table)!.say("機密性1");
    expect(said).toBe("機密性2");
    expect(levelOf(usedOf([{ table, columns: [{ name: "SECURITY_LEVEL" }], rows: [[said]] }]))?.name).toBe("機密性2");
  });

  it("符号で入った値は、名前に読み替えて読む（名前で入った前の行も同じ区分）。読み替えるものがなければ、そのまま", () => {
    const table = { roles: { securityLevel: "SECURITY_LEVEL" } };
    use(SETTINGS);
    expect(rowLabel(table)).toBeNull();
    use({ ...SETTINGS, levels: SETTINGS.levels.map((x, i) => ({ ...x, code: i, en: `Level ${i}` })) });
    const row = rowLabel(table)!;
    expect(row.column).toBe("security_level");
    expect(["2", 2, "機密性２", "Level 2", "極秘", "", null].map(row.say)).toEqual(["機密性2", "機密性2", "機密性2", "Level 2", "極秘", "", null]);
    expect(rowLabel({ roles: {} })).toBeNull();
    expect([levelName("2", ""), levelName("機密性2", "en"), levelName("機密性2", "code"), levelName("極秘", "en"), levelName(null, "en")]).toEqual(["機密性2", "Level 2", "2", "極秘", null]);
  });

  it("英語は出すときの読み替えだけ: ちがう区分に同じ英語があっても（別の区分の名前と同じでも）よく、英語から区分には戻さない", () => {
    const problems: string[] = [];
    current.value = classificationOf({ levels: [{ code: "1", name: "低", en: "Restricted" }, { code: "2", name: "中", en: "restricted" }, { code: "3", name: "高", en: "低" }], default: "低" }, problems);
    expect(problems).toEqual([]);
    expect(["1", "中", "3", "低", "Restricted"].map((v) => levelName(v, "en"))).toEqual(["Restricted", "restricted", "低", "Restricted", "Restricted"]);
    expect(["Restricted", "低"].map((v) => levelNamed(current.value, v)?.name)).toEqual(["高", "低"]);
    // 符号がなければ、読み替えるものはない（条件もサーバーへ送れる）
    use({ levels: [{ name: "低", en: "Low" }, { name: "高", en: "Low" }], default: "低" });
    expect(rowLabel({ roles: { securityLevel: "SECURITY_LEVEL" } })).toBeNull();
  });

  it("カタログごとの読み替えを、同じ名前の表に付ける", () => {
    const source = (n: number, more: object) => ({ spec: { t: "TBL_IMAGE_CATALOG" }, url: `https://x/arcgis/rest/services/C${n}/FeatureServer/0`, at: `imageCatalogs[${n}].url`, label: `カタログ ${n}`, fields: {}, where: null, ...more });
    const words = { values: { S: "機密性3" }, default: "" };
    expect(sqlTables(new Map([["TBL_IMAGE_CATALOG", [source(0, {}), source(1, { words })]]])).map((t) => [t.name, t.words])).toEqual([["TBL_IMAGE_CATALOG", undefined], ["TBL_IMAGE_CATALOG_2", words]]);
  });

  it("役割のない表は、列があっても表の区分", () => {
    use(SETTINGS);
    expect(nameOf(read("TBL_OBSERVATION", ["機密性3"], false))).toBe("機密性2");
  });

  it("使った表をまとめると、同じ表は高いほう", () => {
    use(SETTINGS);
    const u = usedAll([usedTables(["TBL_OBSERVATION", "TBL_SATELLITE"]), usedOf([read("TBL_OBSERVATION", ["機密性3"])]), null]);
    expect([...u].map(([n, x]) => [n, x?.name])).toEqual([["TBL_OBSERVATION", "機密性3"], ["TBL_SATELLITE", "公開"]]);
  });

  it("設定がなければ、表の名前だけが残る（区分なし）", () => {
    const u = usedTables(["TBL_OBSERVATION"]);
    expect([...u]).toEqual([["TBL_OBSERVATION", null]]);
    expect(levelOf(u)).toBeNull();
    expect(markedName("a.csv", levelOf(u))).toBe("a.csv");
  });
});

describe("保存するものの区分", () => {
  it("作成者が上げた区分は、使った表より高いときだけ。業務の記録が入らないものには付けない", () => {
    const c = use(SETTINGS);
    const used = usedTables(["TBL_OBSERVATION"]);
    expect(levelFor({ what: "web-dashboard", used })?.name).toBe("機密性2");
    expect(levelFor({ what: "web-dashboard", used, raised: c.levels[3] })?.name).toBe("機密性3");
    expect(levelFor({ what: "web-dashboard", used, raised: c.levels[1] })?.name).toBe("機密性2");
    expect(levelFor({ what: "web-icons", used: null, raised: c.levels[3] })).toBeNull();
  });

  it("ファイル名の印は 1 度だけ。印のない区分は付けない", () => {
    const c = use(SETTINGS);
    expect(markedName("結果.csv", c.levels[2])).toBe("【機2】結果.csv");
    expect(markedName("【機2】結果.csv", c.levels[2])).toBe("【機2】結果.csv");
    expect(markedName("結果.csv", c.levels[0])).toBe("結果.csv");
  });

  it("PowerPoint はどのスライドにも区分の名前と取扱い。印のない区分は出さない", async () => {
    const c = use(SETTINGS);
    const slides = async (level: Classification["levels"][number] | null, deck: "chart" | "table") => {
      const text = { title: "題", level };
      const p = deck === "chart" ? chartDeck({ kind: "bar", horizontal: true, categories: ["船"], series: [{ name: "件数", values: [1], color: "#257de0" }], xTitle: "", yTitle: "" }, text)
        : tableDeck(["列"], [["2"]], text, undefined, tableDeck(["列"], [["1"]], text));
      const zip = await JSZip.loadAsync(await pptxBytes(p));
      return Promise.all(Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")));
    };
    for (const deck of ["chart", "table"] as const) {
      const marked = await slides(c.levels[2], deck);
      expect(marked.length).toBe(deck === "table" ? 2 : 1);
      for (const s of marked) {
        expect(s).toContain("機密性2（複製・転送は許可制）");
        expect(s).toContain("C2410C");
      }
      for (const s of await slides(c.levels[0], deck)) expect(s).not.toContain("公開");
    }
  });
});

describe("ダッシュボードの区分", () => {
  const layout = (more: Partial<Layout> = {}): Layout => ({ ...parseLayout({ format: DASH_FORMAT, version: DASH_VERSION, panels: [], data: [] }), ...more });

  it("作成者が上げた区分は、構成に入れて保存する。使う表のとおりなら書かない", () => {
    expect(parseLayout(JSON.parse(JSON.stringify(layoutValue(layout({ level: "機密性3" }))))).level).toBe("機密性3");
    expect("level" in layoutValue(layout())).toBe(false);
  });

  it("変更履歴に出る", () => {
    const v = (l: Layout) => ({ title: "題", description: "", shared: false, layout: l });
    const say = (a: Layout, b: Layout) => describeChanges(v(a) as Parameters<typeof describeChanges>[1], v(b) as Parameters<typeof describeChanges>[1]);
    expect(say(layout(), layout({ level: "機密性3" }))).toEqual(["機密区分を「機密性3」に"]);
    expect(say(layout({ level: "機密性3" }), layout())).toEqual(["機密区分を使う表のとおりに"]);
    // 符号で保存したものも名前で
    use({ ...SETTINGS, levels: SETTINGS.levels.map((x, i) => ({ ...x, code: `C${i}`, en: `Level ${i}` })) });
    expect(say(layout(), layout({ level: "C3" }))).toEqual(["機密区分を「機密性3」に"]);
  });
});

describe("保存とコピーの入口", () => {
  // 中身に業務の記録が入らないもの（列の名前・リンク・設定の書き方）は、ここに挙げたものだけ
  const COPIES = ["src/dash/ShareDialog.tsx", "src/etl/NodeSettings.tsx", "src/etl/PublishDialog.tsx", "src/export/save.ts"];
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx|js)$/.test(e.name) ? [join(dir, e.name)] : []));
  const having = (re: RegExp) => files("src").filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => relative(".", f)).sort();

  it("ファイルの保存は export/save.ts だけ（印と監査ログが抜けない）", () => {
    expect(having(/\.download\s*=|showSaveFilePicker|\bdownload=\{/)).toEqual(["src/export/save.ts"]);
  });

  it("クリップボードに直に書くのは、業務の記録が入らないものだけ", () => {
    expect(having(/navigator\.clipboard\b/)).toEqual(COPIES);
  });
});
