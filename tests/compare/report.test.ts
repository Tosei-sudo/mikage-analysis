// 観測記録の報告書（MIKAGE の mikage/core/obs/report.py と、その TS への移し src/obs/report.ts）を比べる。
// 乱数で作った記録（対象物・撮像日時のないもの・消失・不在・不可・数量・確度・消した記録・大きく動いたもの）と不可範囲を、
// 選び方（期間・分類・確度・入れるもの）を変えて同じ JSON で通し、HTML とファイル名が同じかを見る。日時は日本時間でそろえる。
import { describe, expect, it } from "vitest";
import { marking, type Marking } from "../../src/core/classification";
import { markedPage, reportFileName, reportHtml, reportOptions, selectForReport, type Obs, type ObsArea } from "../../src/obs/report";
import { setZone } from "../../src/core/zone";
import { rng } from "./request-run";
import { mikageDir, runPython } from "./py";

process.env.TZ = "Asia/Tokyo";
setZone("jst");

type Rng = ReturnType<typeof rng>;
const MS = Date.parse("2026-12-01T00:00:00Z");
const DAY = 86_400_000;
const KINDS = ["", "船舶", "船舶 > 貨物船", "船舶 > 貨物船 > 〇〇級", "船舶 › 支援船", "航空機 > 戦闘機", "車両", "建物 > 倉庫"];
const ACTS = ["", "停泊", "航行", "駐機", "移動", "工事"];
const LEVELS = ["確定", "推定", "不明"];
/** 報告書の頭の機密区分（なし・印なし・薄い色・取扱いなし）。 */
const MARKS: (Marking | null)[] = [
  null, ...[{ name: "公開", mark: "", color: "#334155", note: "", rank: 0, code: "", en: "" }, { name: "機密性2", mark: "【機2】", color: "#c2410c", note: "複製・転送は許可制", rank: 1, code: "", en: "" },
  { name: "<注意> & \"確認\"", mark: "【注】", color: "#fde047", note: "", rank: 2, code: "", en: "" }, { name: "極秘", mark: "【極】", color: "#991b1b", note: "取扱者 <限り>", rank: 3, code: "", en: "" },
  ].flatMap((x) => [marking(x), marking(x, [{ name: "営業情報", mark: "", rank: 0, code: "", en: "" }, { name: "<技術> & 特許", mark: "", rank: 1, code: "", en: "" }])]),
];
const WORDS = ["", "メモ", "雲 <多い> & \"影\"", "'引用'", "長い備考の文字 100 m"];

function records(r: Rng, n: number): Obs[] {
  const things = Array.from({ length: r.int(1, 8) }, (_, i) => ({ id: `T${i}`, name: r.pick(["", `船${i}`, `機 ${i}`]), lon: 139.6 + r.next() * 0.3, lat: 35.3 + r.next() * 0.3 }));
  return Array.from({ length: n }, (_, i) => {
    const t = r.pick(things);
    if (r.chance(0.4)) {
      // 動く: 近く（30 m 以内）・少し・遠く
      const step = r.pick([0.0001, 0.002, 0.05, 0.3]);
      t.lon += (r.next() - 0.5) * step;
      t.lat += (r.next() - 0.5) * step;
    }
    const unseen = r.chance(0.12) ? r.pick(["雲", "霞", "不可", " "]).trim() : "";
    const present = !unseen && r.chance(0.75);
    const image = r.int(0, 12);
    const created = MS + r.int(-20, 40) * DAY + r.int(0, 86_399) * 1000;
    return {
      id: `R${i}`, imageId: `IMG${image}`, imageName: r.chance(0.8) ? `画像 ${image}` : "", imageTime: r.chance(0.85) ? MS + image * DAY + r.int(0, 3) * 3_600_000 : null,
      objectId: t.id, objectName: r.chance(0.8) ? t.name : "", kind: r.pick(KINDS), activity: present ? r.pick(ACTS) : "", present, note: r.pick(WORDS),
      lon: t.lon, lat: t.lat, createdAt: created, deletedAt: r.chance(0.08) ? created + DAY : null, confidence: r.pick(["", "", ...LEVELS, "ほか"]),
      recordedBy: r.pick(["", "佐藤", "鈴木"]), unseen, quantity: present ? r.pick([null, null, 1, 2, 2.5, 3.5, 30]) : null,
    };
  });
}

function areas(r: Rng, n: number): ObsArea[] {
  return Array.from({ length: n }, (_, i) => {
    const image = r.int(0, 14);
    const created = MS + r.int(-5, 30) * DAY;
    return {
      id: `A${i}`, imageId: `IMG${image}`, imageName: r.chance(0.7) ? `画像 ${image}` : "", imageTime: r.chance(0.8) ? MS + image * DAY : null,
      note: r.pick(WORDS), createdAt: created, deletedAt: r.chance(0.1) ? created + DAY : null, recordedBy: r.pick(["", "佐藤"]), unseen: r.pick(["", "雲", "霞"]),
    };
  });
}

function caseOf(seed: number) {
  const r = rng(seed);
  const start = r.chance(0.6) ? MS + r.int(-3, 6) * DAY : null;
  const end = r.chance(0.6) ? MS + r.int(4, 16) * DAY + r.int(0, 23) * 3_600_000 : null;
  const options = reportOptions({
    title: r.pick(["", "観測報告", "週報 12/1〜 <港>", "a/b:c"]), start, end, kind: r.pick(["", "", "船舶", "船舶 > 貨物船", "航空機", "なし"]),
    confidence: r.pick(["", "", "確定", "推定", "不明", "ほか"]), map: r.chance(0.7), flows: r.chance(0.8), areas: r.chance(0.8), records: r.chance(0.6),
  });
  const context = { store: r.pick(["共有（ArcGIS）", "手元"]), author: r.pick(["", "佐藤"]), made: MS + r.int(0, 40) * DAY + r.int(0, 86_399_000), map: r.chance(0.5) ? "data:image/png;base64,AAAA" : null };
  return { records: records(r, r.int(0, 60)), areas: areas(r, r.int(0, 6)), options, context, levels: LEVELS, level: r.pick(MARKS) };
}

const MIKAGE = mikageDir();

describe.skipIf(!MIKAGE)("観測記録の報告書（MIKAGE の report.py と同じ HTML）", () => {
  it("乱数で作った 300 の場面", () => {
    const cases = Array.from({ length: 300 }, (_, i) => caseOf(1000 + i));
    const py = runPython<{ html: string; name: string }[]>("report_py.py", cases)!;
    cases.forEach((c, i) => {
      const s = selectForReport(c.records, c.areas, c.options, c.levels);
      expect(markedPage(reportHtml(s, c.options, c.context), c.level), `場面 ${i}`).toBe(py[i].html);
      expect(reportFileName(c.options.title, c.context.made)).toBe(py[i].name);
    });
  });
});
