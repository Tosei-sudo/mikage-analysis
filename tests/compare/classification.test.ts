// 機密区分の計算（MIKAGE の mikage/core/classification.py と、その TS への移し src/core/classification.ts）を比べる。
// 乱数で作った設定（読めないものも）と表・区分の文・画像カタログの行を両方に通し、読めなかったところの言葉・区分・表ごとの区分・
// 行の区分が同じかを見る。ダッシュボードの表示の上限（src/core/limit.ts と、MIKAGE の Cap）が出してよいとする区分も。
import { describe, expect, it } from "vitest";
import {
  analysisRoles, classificationOf, current, highest, inkOn, labelOf, levelNamed, levelOfScreen, levelOfTable, levelOfValues, lineOf, markedName, markingValue, rowSays, saidIn, saidOf, shown,
  valueByWords, valueOf, wordsOf, wordsProblems, type Category, type Level, type Marking,
} from "../../src/core/classification";
import { limitOf, sentCap, type Cap } from "../../src/core/limit";
import { mikageDir, runPython } from "./py";
import { rng } from "./request-run";

type Rng = ReturnType<typeof rng>;
const TABLES = ["TBL_OBSERVATION", "TBL_IMAGE_CATALOG", "TBL_IMAGE_CATALOG_2", "tbl_event", "TBL_REFERENCE_INFO", "TBL_SATELLITE", "VW_IMAGE", "VW_REQUEST", "WM_港", "TBL_なし"];
const NAMES = [
  "公開", "機密性１", "機密性2", " 機密性2 ", "機密性3", "極秘", "", null, "2", "３", "level 3", "PUBLIC", 1,
  "機密性2//営業情報", "3//T, b", "1//営業情報・技術情報", "2//特許・謎、Ｂ；謎;", "//技術情報", " // ", "極秘//未知・P・別の謎", "公開//輸出・管理,営業情報", "2//", "2//B//T", "機密性1//,・,",
];

function settingsOf(r: Rng): unknown {
  if (r.chance(0.05)) return r.pick([null, false, true, "機密性2", [], { levels: "機密性2" }, { levels: [] }]);
  const coded = r.chance(0.6);
  const level = (name: string, i = 9) => (r.chance(0.15) ? name : {
    name, ...(coded && r.chance(0.9) ? { code: r.pick([i, String(i), ` ${i} `, "2", "機密性1", 2.5, "a//b"]) } : {}), ...(coded && r.chance(0.8) ? { en: r.pick([`Level ${i}`, `Level ${i}`, "Public", "2", "", 7]) } : {}),
    ...(r.chance(0.8) ? { mark: r.pick(["", "【機2】", " 【機 3】 ", "a/b:c", "【】", 3]) } : {}), ...(r.chance(0.7) ? { color: r.pick(["#c2410c", "#FDE047", "red", "#fff", 5]) } : {}),
    ...(r.chance(0.6) ? { note: r.pick(["複製・転送は許可制", "  二行\n の文 ", "", 1]) } : {}),
  });
  const names = ["公開", "機密性1", "機密性2", "機密性3"].slice(0, r.int(1, 4));
  const levels: unknown[] = names.map((x, i) => level(x, i));
  if (r.chance(0.2)) levels.push(r.pick([level("機密性１"), 5, { mark: "【?】" }, "", level("機密//4")]));
  const kind = (name: string, code: string) => (r.chance(0.2) ? name : {
    name, ...(r.chance(0.8) ? { code: r.pick([code, code, "B", "技術情報", "a,b", 7]) } : {}), ...(r.chance(0.6) ? { en: r.pick(["Business", "Technical", "", 3]) } : {}),
    ...(r.chance(0.7) ? { mark: r.pick(["", "営業", "技術", "a/b"]) } : {}), ...(r.chance(0.1) ? { color: "#111111" } : {}),
  });
  const kinds = [["営業情報", "B"], ["技術情報", "T"], ["特許", "P"], ["輸出・管理", "X"], ["営業情報・特別", "BS"]].filter(() => r.chance(0.7)).map(([n, c]) => kind(n, c));
  if (r.chance(0.15)) kinds.push(r.pick<any>([kind("技術情報", "Z"), 5, { code: "Q" }, kind("甲、乙", "K")]));
  const pick = () => {
    const name = r.pick([...names, "機密性２", "極秘", null, "1", "Level 2"]);
    if (r.chance(0.55)) return name;
    return {
      ...(r.chance(0.9) ? { level: name } : {}),
      ...(r.chance(0.8) ? { categories: r.pick<unknown>([["営業情報"], ["T", "営業情報"], ["特許", "輸出・管理"], ["未知"], [], [""], "営業情報", [5], [" 技術情報 ", "技術情報"]]) } : {}),
    };
  };
  const tables = Object.fromEntries(["TBL_OBSERVATION", "TBL_IMAGE_CATALOG", "TBL_EVENT", "tbl_reference_info", "TBL_SATELLITE", "VW_IMAGE", "TBL IMAGE", "TBL_REQUEST_HISTORY"].filter(() => r.chance(0.5)).map((t) => [t, pick()]));
  return {
    levels, ...(r.chance(0.8) ? { categories: r.chance(0.05) ? "営業情報" : kinds } : {}), ...(r.chance(0.85) ? { default: pick() } : {}),
    ...(r.chance(0.85) ? { tables: r.chance(0.05) ? 3 : tables } : {}),
  };
}

/** 画像カタログの securityLevel（外部のカタログの対比表と、値のない画像の区分）。 */
function wordsSettingOf(r: Rng): unknown {
  if (r.chance(0.2)) return r.pick([null, "機密性2", [], {}, 3]);
  const name = () => r.pick<unknown>(["公開", "機密性1", "機密性２", " 機密性3 ", "極秘", "", 2, null, "3", "level 1"]);
  const said = () => ({ ...(r.chance(0.7) ? { level: name() } : {}), ...(r.chance(0.6) ? { categories: r.pick<unknown>([["営業情報"], ["B", "特許"], ["未知"], [], "技術情報", ["営業情報, 特許"]]) } : {}) });
  const rule = () => (r.chance(0.03) ? 5 : {
    ...(r.chance(0.75) ? { field: r.pick(["CLASS_TXT", "HANDLING", "SECURITY_LEVEL", "", "取扱", 4]) } : {}),
    ...(r.chance(0.95) ? { match: r.pick<unknown>(["S", "S*", "*patent*", "ｃ", "c-(biz)", "*", " ", 3, "S-TEC?", null, "営業*秘"]) } : {}), ...said(),
  });
  return {
    ...(r.chance(0.85) ? { rules: r.chance(0.05) ? { S: "公開" } : Array.from({ length: r.int(0, 6) }, rule) } : {}),
    ...(r.chance(0.6) ? { default: r.chance(0.6) ? name() : said() } : {}),
  };
}

const VALUES = ["S", "s-tech", "C", "ｃ", "c-(BIZ)", "S-TEC?", "S-TECH/PATENT", "3", "３", "機密性1", "機密性2", "極秘", "", " ", null, "営業・極秘", "T,B", "営業情報・技術情報", 3, "謎"];
const rowOf = (r: Rng): Record<string, unknown> =>
  Object.fromEntries(["CLASS_TXT", "HANDLING", "SECURITY_LEVEL", "SECURITY_CATEGORY"].filter(() => r.chance(0.85)).map((n) => [n, r.pick(VALUES)]));

/** 表示の上限（一覧にない・空のレベル、一覧にない情報の種類も）。 */
const CAPS: Cap[] = ["公開", "機密性１", "2", "機密性3", "極秘", ""].flatMap((level) => [undefined, [], ["営業情報"], ["T", "特許", "未知"]].map((categories) => ({ level, ...(categories ? { categories } : {}) })));

const WORDS = ["name", "en", "code"];
const entry = (x: Level | Category) => ({ name: x.name, mark: x.mark, rank: x.rank, code: x.code, en: x.en, value: valueOf(x), said: WORDS.map((w) => saidIn(x, w)) });
const marking = (m: Marking | null) => (m === null ? null : {
  name: m.name, mark: m.mark, value: markingValue(m), color: m.color, note: m.note, rank: m.rank, shown: shown(m), ink: inkOn(m), line: lineOf(m),
  said: WORDS.map((w) => (["", "level", "category"] as const).map((part) => saidOf(m, w, part))),
});

interface Case { settings: unknown; wordsSetting: unknown; level: string; category: string; tables: string[]; names: unknown[]; rows: Record<string, unknown>[]; caps: string[] }

function run(c: Case) {
  const problems: string[] = [];
  const s = classificationOf(c.settings, problems);
  current.value = s;
  const [said, at]: [string[], string] = [[], "imageCatalogs[0].securityLevel"];
  const w = wordsOf(c.wordsSetting, said, at, c.level, c.category);
  const roles = Object.fromEntries([["id", "IMG_ID"], ["securityLevel", c.level], ["securityCategory", c.category]].filter(([, v]) => v));
  const says = rowSays({ roles: analysisRoles(roles, w), words: w });
  // （ページの列の名前は小文字、読んでいない属性は undefined）
  const upper = (m: Map<string, unknown>) => Object.fromEntries([...m].map(([k, v]) => [k.toUpperCase(), v ?? null]));
  const name = (x: Marking | null) => x?.name ?? null;
  return {
    problems,
    levels: s.levels.map(entry),
    categories: s.categories.map(entry),
    tables: c.tables.map((t) => marking(levelOfTable(s, t))),
    highest: marking(highest(c.tables.map((t) => levelOfTable(s, t)))),
    screen: marking(levelOfScreen(s)),
    named: c.names.map((n) => marking(levelNamed(s, n))),
    labels: c.names.map((n) => labelOf(s, n)),
    files: c.names.map((n) => markedName("結果.csv", levelNamed(s, n))),
    items: c.tables.flatMap((t) => c.names.map((n) => name(t.startsWith("TBL_IMAGE_CATALOG") ? highest([levelOfTable(s, t), levelNamed(s, n)]) : levelOfValues(t, [n])))),
    images: c.names.map((n) => name(levelOfValues("TBL_IMAGE_CATALOG", [n]))),
    values: c.rows.map((row) => valueByWords(s, w, (k) => row[k])),
    reads: says && [upper(says.columns), says.reads],
    rows: says && c.rows.map((row) => upper(says.of((k) => row[k]))),
    wordsProblems: [...said, ...wordsProblems(s, w, at)],
    allowed: CAPS.map((cap) => limitOf(s, cap)).filter((x) => !x.all).map((x) => [...c.tables.map((t) => levelOfTable(s, t)), ...c.names.map((n) => levelNamed(s, n))].map((m) => x.allows(m))),
  };
}

describe.skipIf(!mikageDir())("機密区分（MIKAGE の classification.py と同じ）", () => {
  it("乱数で作った 600 の設定", () => {
    const cases: Case[] = Array.from({ length: 600 }, (_, i) => {
      const r = rng(9500 + i);
      const settings = settingsOf(rng(500 + i));
      return {
        settings, wordsSetting: wordsSettingOf(r), level: r.pick(["SECURITY_LEVEL", "SECURITY_LEVEL", "CLASS_TXT", ""]), category: r.pick(["SECURITY_CATEGORY", ""]),
        tables: TABLES, names: NAMES, rows: Array.from({ length: 12 }, () => rowOf(r)),
        caps: CAPS.map((cap) => sentCap(limitOf(classificationOf(settings, []), cap))).filter(Boolean), // （何も除かない上限は、MIKAGE に渡さない）
      };
    });
    const py = runPython<ReturnType<typeof run>[]>("classification_py.py", cases)!;
    cases.forEach((c, i) => expect(run(c), `設定 ${i}: ${JSON.stringify(c.settings)} ${JSON.stringify(c.wordsSetting)} ${JSON.stringify(c.rows)}`).toEqual(py[i]));
  }, 60_000); // Python を起こして 600 件を比べる（CI の機械で約 7 秒）
});
