// 機密区分の計算（MIKAGE の mikage/core/classification.py と、その TS への移し src/core/classification.ts）を比べる。
// 乱数で作った設定（読めないものも）と表・区分の名前を両方に通し、読めなかったところの言葉・区分・表ごとの区分が同じかを見る。
import { describe, expect, it } from "vitest";
import { classificationOf, current, highest, inkOn, levelNamed, levelOfScreen, levelOfTable, levelOfValues, lineOf, markedName, nameByWords, shown, wordsOf, wordsProblems, type Level } from "../../src/core/classification";
import { mikageDir, runPython } from "./py";
import { rng } from "./request-run";

type Rng = ReturnType<typeof rng>;
const TABLES = ["TBL_OBSERVATION", "TBL_IMAGE_CATALOG", "TBL_IMAGE_CATALOG_2", "tbl_event", "TBL_REFERENCE_INFO", "VW_IMAGE", "VW_REQUEST", "WM_港", "TBL_なし"];
const NAMES = ["公開", "機密性１", "機密性2", " 機密性2 ", "機密性3", "極秘", "", null];

function settingsOf(r: Rng): unknown {
  if (r.chance(0.05)) return r.pick([null, false, true, "機密性2", [], { levels: "機密性2" }, { levels: [] }]);
  const level = (name: string) => (r.chance(0.15) ? name : {
    name, ...(r.chance(0.8) ? { mark: r.pick(["", "【機2】", " 【機 3】 ", "a/b:c", 3]) } : {}), ...(r.chance(0.7) ? { color: r.pick(["#c2410c", "#FDE047", "red", "#fff", 5]) } : {}),
    ...(r.chance(0.6) ? { note: r.pick(["複製・転送は許可制", "  二行\n の文 ", "", 1]) } : {}),
  });
  const names = ["公開", "機密性1", "機密性2", "機密性3"].slice(0, r.int(1, 4));
  const levels: unknown[] = names.map(level);
  if (r.chance(0.2)) levels.push(r.pick([level("機密性１"), 5, { mark: "【?】" }, ""]));
  const pick = () => r.pick([...names, "機密性２", "極秘", null]);
  const tables = Object.fromEntries(["TBL_OBSERVATION", "TBL_IMAGE_CATALOG", "TBL_EVENT", "tbl_reference_info", "VW_IMAGE", "TBL IMAGE", "TBL_REQUEST_HISTORY"].filter(() => r.chance(0.5)).map((t) => [t, pick()]));
  return { levels, ...(r.chance(0.85) ? { default: pick() } : {}), ...(r.chance(0.85) ? { tables: r.chance(0.05) ? 3 : tables } : {}) };
}

/** 画像カタログの securityLevel（値の読み替えと、値のない画像の区分）。 */
function wordsSettingOf(r: Rng): unknown {
  if (r.chance(0.2)) return r.pick([null, "機密性2", [], {}, 3]);
  const name = () => r.pick(["公開", "機密性1", "機密性２", " 機密性3 ", "極秘", "", 2, null]);
  const values = Object.fromEntries(["S", "ｃ", " U ", "3", "機密性1", " "].filter(() => r.chance(0.6)).map((w) => [w, name()]));
  return { ...(r.chance(0.85) ? { values: r.chance(0.05) ? ["S"] : values } : {}), ...(r.chance(0.6) ? { default: name() } : {}) };
}
const WORDS = ["S", "s", "C", "u", "3", "３", "機密性1", "機密性2", "極秘", "", " "];

interface Said { name: string; mark: string; color: string; note: string; rank: number; shown: boolean; ink: string; line: string }
interface Answer {
  problems: string[]; levels: Said[]; tables: (string | null)[]; highest: string | null; screen: string | null; named: (string | null)[]; files: string[];
  items: (string | null)[]; images: (string | null)[]; words: string[]; wordsProblems: string[];
}

describe.skipIf(!mikageDir())("機密区分（MIKAGE の classification.py と同じ）", () => {
  it("乱数で作った 400 の設定", () => {
    const cases = Array.from({ length: 400 }, (_, i) => ({ settings: settingsOf(rng(500 + i)), tables: TABLES, names: NAMES, wordsSetting: wordsSettingOf(rng(9500 + i)), words: WORDS }));
    const py = runPython<Answer[]>("classification_py.py", cases)!;
    const name = (x: Level | null) => x?.name ?? null;
    cases.forEach((c, i) => {
      const problems: string[] = [];
      const s = classificationOf(c.settings, problems);
      current.value = s;
      const said: string[] = [];
      const w = wordsOf(c.wordsSetting, said, "imageCatalogs[0].securityLevel");
      expect({
        problems,
        levels: s.levels.map((x) => ({ ...x, shown: shown(x), ink: inkOn(x), line: lineOf(x) })),
        tables: c.tables.map((t) => name(levelOfTable(s, t))),
        highest: name(highest(c.tables.map((t) => levelOfTable(s, t)))),
        screen: name(levelOfScreen(s)),
        named: c.names.map((n) => name(levelNamed(s, n))),
        files: c.names.map((n) => markedName("結果.csv", levelNamed(s, n))),
        items: c.tables.flatMap((t) => c.names.map((n) => name(t.startsWith("TBL_IMAGE_CATALOG") ? highest([levelOfTable(s, t), levelNamed(s, n)]) : levelOfValues(t, [n])))),
        images: c.names.map((n) => name(levelOfValues("TBL_IMAGE_CATALOG", [n]))),
        words: c.words.map((v) => nameByWords(w, v)),
        wordsProblems: [...said, ...wordsProblems(s, w, "imageCatalogs[0].securityLevel")],
      }, `設定 ${i}: ${JSON.stringify(c.settings)} ${JSON.stringify(c.wordsSetting)}`).toEqual(py[i]);
    });
  });
});
