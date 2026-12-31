// 機密区分: 行の区分での引き上げ・保存するものに付ける区分・印（MIKAGE との一致は tests/compare/classification.test.ts）。
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import JSZip from "jszip";
import { afterEach, describe, expect, it } from "vitest";
import { levelFor } from "../../src/core/audit";
import {
  NONE, analysisRoles, categoryName, classificationOf, current, hasCategory, highest, levelName, levelNamed, levelOf, markedName, marking, rowSays, usedAll, usedOf, usedTables, wordsOf,
  type Classification, type Marking,
} from "../../src/core/classification";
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

  it("外部のカタログの値は、対比表でレベルと情報の種類に振り分ける（当たった行をすべて重ねる。値のない画像は default）", () => {
    use({ ...SETTINGS, categories: ["営業情報", "技術情報", "特許"] });
    const words = wordsOf({ rules: [
      { match: "S*", level: "機密性3" }, { match: "1", level: "公開" }, { match: "*-TEC", categories: ["技術情報"] }, { field: "HANDLING", match: "*PATENT*", level: "機密性2", categories: ["特許"] },
    ], default: { level: "機密性1", categories: ["営業情報"] } }, [], "x", "CLASS_TXT");
    const roles = analysisRoles({ securityLevel: "CLASS_TXT" }, words);
    expect(roles).toEqual({ securityLevel: "SECURITY_LEVEL", securityCategory: "SECURITY_CATEGORY" });
    const table = { name: "TBL_IMAGE_CATALOG", kind: "TBL_IMAGE_CATALOG", roles, words };
    const row = rowSays(table)!;
    expect(row.made).toEqual([["SECURITY_LEVEL", "level"], ["SECURITY_CATEGORY", "category"]]);
    expect(row.reads).toEqual(["CLASS_TXT", "HANDLING"]);
    const say = (CLASS_TXT: unknown, HANDLING: unknown = null) => [...row.of((n) => ({ CLASS_TXT, HANDLING })[n]).values()];
    expect(say(1)).toEqual(["公開", null]);
    expect(say("ｓ-tec")).toEqual(["機密性3", "技術情報"]);
    expect(say("S-TEC", "us patent only")).toEqual(["機密性3", "技術情報・特許"]);
    expect(say("1", "PATENT")).toEqual(["機密性2", "特許"]);
    expect(say(null, "")).toEqual(["機密性1", "営業情報"]);
    // どの行もレベルを決めない値は、書いてあるまま（区分の名前ならその区分、一覧になければいちばん高いレベルとして数える）
    expect(say("機密性２")).toEqual(["機密性2", null]);
    expect(say("謎")).toEqual(["謎", null]);
    const of = (...values: [unknown, unknown?][]) =>
      levelOf(usedOf([{ table, columns: [{ name: "SECURITY_LEVEL" }, { name: "SECURITY_CATEGORY" }], rows: values.map(([x, h]) => say(x, h)) }]))?.name;
    expect(of([1])).toBe("公開");
    expect(of([1], [null])).toBe("機密性1・営業情報");
    expect(of([1], ["1", "PATENT"], ["S-TEC"])).toBe("機密性3・技術情報・特許");
    expect(of(["謎"])).toBe("機密性3");
    // 読んだ行がなければ表の区分。列があるのに読んでいないときも、低く見せない
    expect(of()).toBe("機密性2");
    expect(levelOf(usedOf([{ table, columns: [{ name: "IMG_ID" }], rows: [["i1"]] }]))?.name).toBe("機密性2");
    // 区分の列も対比表もなく default だけのカタログは、どの画像も default
    const only = { ...table, roles: {}, words: wordsOf({ default: "機密性1" }, [], "x") };
    expect(rowSays(only)).toBeNull();
    expect(levelOf(usedOf([{ table: only, columns: [{ name: "IMG_ID" }], rows: [["i1"]] }]))?.name).toBe("機密性1");
  });

  it("情報の種類は、読んだ行のものをすべて足す。レベルはいちばん高いもの（極秘の技術情報と秘密の営業情報 → 極秘・営業情報・技術情報）", () => {
    use({ levels: [{ name: "秘密", mark: "【秘】" }, { name: "極秘", mark: "【極秘】" }], categories: [{ name: "営業情報", mark: "営業" }, "技術情報"], default: "秘密", tables: { TBL_EVENT: { level: "秘密", categories: ["営業情報"] } } });
    const rows = (...list: [string, string][]) => usedOf([{
      table: { name: "TBL_OBSERVATION", kind: "TBL_OBSERVATION", roles: { securityLevel: "SECURITY_LEVEL", securityCategory: "SECURITY_CATEGORY" } },
      columns: [{ name: "SECURITY_LEVEL" }, { name: "SECURITY_CATEGORY" }], rows: list,
    }]);
    const both = levelOf(rows(["極秘", "技術情報"], ["秘密", "営業情報"]))!;
    expect([both.name, both.mark]).toEqual(["極秘・営業情報・技術情報", "【極秘・営業・技術情報】"]);
    expect(levelOf(rows(["", "技術情報"]))?.name).toBe("秘密・技術情報");
    expect(levelOf(usedAll([rows(["", "技術情報"]), usedTables(["TBL_EVENT"])]))?.name).toBe("秘密・営業情報・技術情報");
    // 足すものがなければ同じもの（画面を描き直さない）
    expect(highest([both, levelNamed(current.value, "極秘//営業情報")])).toBe(both);
  });

  it("符号で入った値は、名前に読み替えて読む（名前で入った前の行も同じ区分）。読み替えるものがなければ、そのまま", () => {
    const table = { roles: { securityLevel: "SECURITY_LEVEL" } };
    use(SETTINGS);
    expect(rowSays(table)).toBeNull();
    use({ ...SETTINGS, levels: SETTINGS.levels.map((x, i) => ({ ...x, code: i, en: `Level ${i}` })) });
    const row = rowSays(table)!;
    expect([[...row.columns], row.made]).toEqual([[["security_level", "level"]], []]);
    expect(["2", 2, "機密性２", "Level 2", "極秘", "", null].map((v) => row.of(() => v).get("security_level"))).toEqual(["機密性2", "機密性2", "機密性2", "Level 2", "極秘", "", null]);
    expect(rowSays({ roles: {} })).toBeNull();
    expect([levelName("2", ""), levelName("機密性2", "en"), levelName("機密性2", "code"), levelName("極秘", "en"), levelName(null, "en")]).toEqual(["機密性2", "Level 2", "2", "極秘", null]);
  });

  it("情報の種類の言い方と、付いているかの確かめ（SQL の CATEGORY_NAME・HAS_CATEGORY）", () => {
    use({ ...SETTINGS, categories: [{ name: "営業情報", code: "B", en: "Business" }, { name: "技術情報", code: "T", en: "Technical" }] });
    expect(["T,B", "技術情報・営業情報", "謎", "", null].map((v) => categoryName(v, ""))).toEqual(["営業情報・技術情報", "営業情報・技術情報", "謎", null, null]);
    expect([categoryName("営業情報・技術情報", "en"), categoryName("営業情報・技術情報", "code")]).toEqual(["Business, Technical", "B,T"]);
    expect([hasCategory("営業情報・技術情報", "T"), hasCategory("営業情報", "技術情報"), hasCategory("B,T", "営業情報・技術情報"), hasCategory("B", "B,T"), hasCategory(null, "B"), hasCategory("B", "")])
      .toEqual([true, false, true, false, false, false]);
  });

  it("英語は出すときの読み替えだけ: ちがう区分に同じ英語があっても（別の区分の名前と同じでも）よく、英語から区分には戻さない", () => {
    const problems: string[] = [];
    current.value = classificationOf({ levels: [{ code: "1", name: "低", en: "Restricted" }, { code: "2", name: "中", en: "restricted" }, { code: "3", name: "高", en: "低" }], default: "低" }, problems);
    expect(problems).toEqual([]);
    expect(["1", "中", "3", "低", "Restricted"].map((v) => levelName(v, "en"))).toEqual(["Restricted", "restricted", "低", "Restricted", "Restricted"]);
    expect(["Restricted", "低"].map((v) => levelNamed(current.value, v)?.name)).toEqual(["高", "低"]);
    // 符号がなければ、読み替えるものはない（条件もサーバーへ送れる）
    use({ levels: [{ name: "低", en: "Low" }, { name: "高", en: "Low" }], default: "低" });
    expect(rowSays({ roles: { securityLevel: "SECURITY_LEVEL" } })).toBeNull();
  });

  it("カタログごとの対比表を、その表に付ける（区分の役割は、振り分けて作る列に）", () => {
    const source = (n: number, more: object) => ({ spec: { t: "TBL_IMAGE_CATALOG" }, url: `https://x/arcgis/rest/services/C${n}/FeatureServer/0`, at: `imageCatalogs[${n}].url`, label: `カタログ ${n}`, fields: { id: "IMG_ID", securityLevel: "CLASS_TXT" }, where: null, ...more });
    const words = wordsOf({ rules: [{ match: "S", level: "機密性3" }] }, [], "x", "CLASS_TXT");
    expect(sqlTables(new Map([["TBL_IMAGE_CATALOG", [source(0, {}), source(1, { words })]]])).map((t) => [t.name, t.roles, t.words])).toEqual([
      ["TBL_IMAGE_CATALOG", { id: "IMG_ID", securityLevel: "CLASS_TXT" }, undefined], ["TBL_IMAGE_CATALOG_2", { id: "IMG_ID", securityLevel: "SECURITY_LEVEL", securityCategory: "SECURITY_CATEGORY" }, words],
    ]);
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
    expect(levelFor({ what: "web-dashboard", used, raised: marking(c.levels[3]) })?.name).toBe("機密性3");
    expect(levelFor({ what: "web-dashboard", used, raised: marking(c.levels[1]) })?.name).toBe("機密性2");
    // 情報の種類だけを足す（レベルは使った表のまま）
    use({ ...SETTINGS, categories: ["営業情報"] });
    expect(levelFor({ what: "web-dashboard", used, raised: levelNamed(current.value, "//営業情報") })?.name).toBe("機密性2・営業情報");
    expect(levelFor({ what: "web-icons", used: null, raised: marking(c.levels[3]) })).toBeNull();
  });

  it("ファイル名の印は 1 度だけ。印のない区分は付けない", () => {
    const c = use(SETTINGS);
    expect(markedName("結果.csv", marking(c.levels[2]))).toBe("【機2】結果.csv");
    expect(markedName("【機2】結果.csv", marking(c.levels[2]))).toBe("【機2】結果.csv");
    expect(markedName("結果.csv", marking(c.levels[0]))).toBe("結果.csv");
  });

  it("PowerPoint はどのスライドにも区分の名前と取扱い。印のない区分は出さない", async () => {
    const c = use(SETTINGS);
    const slides = async (level: Marking | null, deck: "chart" | "table") => {
      const text = { title: "題", level };
      const p = deck === "chart" ? chartDeck({ kind: "bar", horizontal: true, categories: ["船"], series: [{ name: "件数", values: [1], color: "#257de0" }], xTitle: "", yTitle: "" }, text)
        : tableDeck(["列"], [["2"]], text, undefined, tableDeck(["列"], [["1"]], text));
      const zip = await JSZip.loadAsync(await pptxBytes(p));
      return Promise.all(Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map((n) => zip.file(n)!.async("string")));
    };
    for (const deck of ["chart", "table"] as const) {
      const marked = await slides(marking(c.levels[2]), deck);
      expect(marked.length).toBe(deck === "table" ? 2 : 1);
      for (const s of marked) {
        expect(s).toContain("機密性2（複製・転送は許可制）");
        expect(s).toContain("C2410C");
      }
      for (const s of await slides(marking(c.levels[0]), deck)) expect(s).not.toContain("公開");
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
    expect(say(layout(), layout({ level: "機密性3" }))).toEqual(["機密区分を「機密性3」に変更"]);
    expect(say(layout({ level: "機密性3" }), layout())).toEqual(["機密区分を使用する表の区分に変更"]);
    // 符号で保存したものも名前で
    use({ ...SETTINGS, levels: SETTINGS.levels.map((x, i) => ({ ...x, code: `C${i}`, en: `Level ${i}` })) });
    expect(say(layout(), layout({ level: "C3" }))).toEqual(["機密区分を「機密性3」に変更"]);
    expect(say(layout(), layout({ level: "C3//営業情報,特許" }))).toEqual(["機密区分を「機密性3・営業情報・特許」に変更"]);
  });
});

describe("保存とコピーの入口", () => {
  // 中身に業務の記録が入らないもの（列の名前・リンク・設定の書き方・リファレンスに同梱した例の文）は、ここに挙げたものだけ
  const COPIES = ["src/dash/ShareDialog.tsx", "src/etl/NodeSettings.tsx", "src/etl/PublishDialog.tsx", "src/export/save.ts",
    "src/ui/reference/ReferencePane.tsx"];
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx|js)$/.test(e.name) ? [join(dir, e.name)] : []));
  const having = (re: RegExp) => files("src").filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => relative(".", f)).sort();

  it("ファイルの保存は export/save.ts だけ（印と監査ログが抜けない）", () => {
    expect(having(/\.download\s*=|showSaveFilePicker|\bdownload=\{/)).toEqual(["src/export/save.ts"]);
  });

  it("クリップボードに直に書くのは、業務の記録が入らないものだけ", () => {
    expect(having(/navigator\.clipboard\b/)).toEqual(COPIES);
  });
});
