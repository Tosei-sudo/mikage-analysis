// 入力「観測記録の作成」に混ぜる AI の結果の決まり（src/dash/inputs/obs-new-ai.ts）を MIKAGE の観測記録ドック（ui/obs_dock の
// ai.py・form.py、core/ai/review.py）と比べる: 出どころの言葉と説明・上の行の言葉・要確認の順・フォームに入る値・選べる確信度。
// 照合は乱数で作り、ページが読む形は MIKAGE の窓口（core/dash_inputs/obs_ai.py の look）に作らせる。
// 比べないもの（どちらも今の動き）:
// - 一致した対象物のフォームの種別: MIKAGE は AI の言う分類がより細かいとき（または対象物が未分類のとき）AI の分類を入れる。ページは前の記録の分類のまま
// - 10 km 以上の距離は、MIKAGE は「12 km」、ページは「12.0 km」。確信度がちょうど 0.125 のような中間の値は丸めの向きが違う
// - 上の行: 下限で除いた結果しかないとき・一部の取得に失敗したときの言葉はページと MIKAGE で違う
import { beforeAll, describe, expect, it } from "vitest";
import {
  ASK_OVER, type AiRead, LEASTS, MOST_AT_ONCE, SURES, aiOf, formOfMatch, formOfNew, foundFor, originOf, queueOf, readScores, scoreText, summaryOf,
} from "../../src/dash/inputs/obs-new-ai";
import type { Form, Rec } from "../../src/dash/inputs/obs-new";
import { mikageDir, runPython } from "./py";
import { type Rng } from "./request-cases";
import { rng } from "./request-run";

interface PyForm { object: string; kind: string; activity: string; note: string; confidence: string; length: string; width: string; heading: string; at: [number, number]; origin: string }
interface PyCase { read: AiRead; bar: string; origins: Record<string, [string, string]>; queue: string[]; new: Record<string, PyForm>; again: Record<string, PyForm> }
interface Py { cases: PyCase[]; scores: string[]; least: number[]; sure: number[]; first: number; ask: number; most: number }

const KINDS = ["船舶", "船舶 > 貨物船", "船舶 > 貨物船 > 〇〇級", "航空機", "車両"];
const size = (r: Rng, most: number) => (r.chance(0.3) ? null : Math.round(r.next() * most * 1000) / 1000 + 0.0003);

function caseOf(seed: number) {
  const r = rng(seed);
  const things = Array.from({ length: r.int(0, 6) }, (_, i) => ({
    id: `T${i}`, name: r.pick(["", `対象物-${i}`]), kind: r.pick(["", ...KINDS, "分類にない"]), activity: r.pick(["", "停泊"]), confidence: r.pick(["", "推定"]), note: r.pick(["", "前の備考"]),
    lon: 139 + r.next(), lat: 35 + r.next(), length: size(r, 300), width: size(r, 40), heading: size(r, 360), member: r.chance(0.2) ? "M1" : "",
  }));
  const ids = things.map((t) => t.id);
  const results = Array.from({ length: r.int(0, 9) }, (_, i) => {
    const options = r.some(ids, 3).map((object) => ({ object, distance: r.next() * r.pick([20, 900, 9_900]), reasons: r.some(["同じ分類", "長さ ±4%", "分類不明"]), rule: r.pick([null, "", "港の決まり"]) }));
    return {
      cls: r.pick(["ship", "車両", ""]), kind: r.pick([...KINDS, "分類にない"]), score: r.chance(0.15) ? null : r.next(), model: r.pick(["", "yolo"]), name: r.pick(["", `結果 ${i}`]), activity: r.pick(["", "航行"]),
      note: r.pick(["", "AI の備考"]), confidence: r.pick(["", "確実"]), lon: 139 + r.next(), lat: 35 + r.next(), length: size(r, 300), width: size(r, 40), heading: size(r, 360),
      options, tier: options.length ? r.pick(["auto", "auto", "candidate"]) : "new", pick: r.chance(0.2) ? r.pick(["", ...ids]) : null,
      here: ids.length && r.chance(0.1) ? r.pick(ids) : "", done: r.pick(["", "", "", "", "記録", "誤検出"]),
    };
  });
  return { things, results, below: r.pick([0, 0, 0, 3]), least: r.pick([0, 0.3]), sure: r.pick([0.6, 0.8, 0.95]), check: r.pick([null, 0.7]), why: r.pick(["", "", "列なし"]), problems: r.chance(0.2) ? ["つながらない"] : [] };
}
type Case = ReturnType<typeof caseOf>;
const recOf = (t: Case["things"][number]): Rec => ({
  id: `R-${t.id}`, objectId: t.id, name: t.name, kind: t.kind, activity: t.activity, confidence: t.confidence, quantity: null, note: t.note, present: true, unseen: "", imageId: "A", imageTime: 0,
  updatedAt: 0, lon: t.lon, lat: t.lat, length: t.length, width: t.width, heading: t.heading, file: "", px: null, py: null, building: "", by: "", mine: true, review: "",
});
const number = (text: string) => (text === "" ? null : Number(text));
const said = (f: Form | PyForm) => ({ object: f.object, activity: f.activity, note: f.note, confidence: f.confidence, length: number(f.length), width: number(f.width), heading: number(f.heading), at: f.at });

describe.skipIf(!mikageDir())("観測記録の作成の AI の結果（MIKAGE と同じ答え）", () => {
  const cases = Array.from({ length: 500 }, (_, i) => caseOf(8000 + i));
  const r = rng(77);
  const scores = [null, 0, 1, 0.005, 0.995, ...Array.from({ length: 300 }, () => r.next())];
  let py: Py;
  beforeAll(() => { py = runPython<Py>("obs_ai_py.py", { cases, kinds: KINDS, scores })!; });

  it("出どころ: 一致・候補・該当なしの言葉と説明", () => {
    const seen: Record<string, number> = {};
    cases.forEach((c, i) => {
      const ai = aiOf(py.cases[i].read);
      for (const t of c.things) {
        const at = `${i} ${t.id}`, got = originOf(ai, t.id), [text, tip] = py.cases[i].origins[t.id];
        expect(got?.text ?? "", at).toBe(text);
        seen[got?.look ?? ""] = (seen[got?.look ?? ""] ?? 0) + 1;
        const lines = tip.split("\n");
        // 候補と該当なしの最後の行は、画面の作りに合わせた言葉（MIKAGE は「別の行に」、確信度の下限も言う）
        if (got?.look === "match" || got?.look === "sure") expect(got.tip.split("\n"), at).toEqual(lines);
        else if (got?.look === "maybe") expect(got.tip.split("\n").slice(0, -1), at).toEqual(lines.slice(0, -1).filter((x) => !x.includes("紛らわしい")));
        else if (got) expect(got.tip, at).toBe(lines[0]);
      }
    });
    expect(Math.min(seen.sure, seen.match, seen.maybe, seen.none)).toBeGreaterThan(50);
  });

  it("上の行の数、要確認の順", () => {
    let told = 0;
    cases.forEach((c, i) => {
      const ai = aiOf(py.cases[i].read);
      if (!c.below && !(c.problems.length && ai.read.total)) {
        expect(summaryOf(ai), String(i)).toBe(py.cases[i].bar);
        told++;
      }
      // 確信度なしどうしの順は、一覧の並びのまま（MIKAGE は結果の並び）
      const queue = queueOf(ai, c.sure), last = queue.findIndex((x) => x.score === null), split = last < 0 ? queue.length : last, tags = queue.map((x) => x.tag);
      expect([tags.slice(0, split), tags.slice(split).sort()], String(i)).toEqual([py.cases[i].queue.slice(0, split), py.cases[i].queue.slice(split).sort()]);
    });
    expect(told).toBeGreaterThan(250);
  });

  it("フォームに入る値: 新規と、一致した対象物の継続", () => {
    let fresh = 0, again = 0;
    cases.forEach((c, i) => {
      const ai = aiOf(py.cases[i].read), want = py.cases[i];
      expect(ai.fresh.map((x) => x.tag).sort(), String(i)).toEqual(Object.keys(want.new).sort());
      for (const x of ai.fresh) {
        const f = formOfNew(x, KINDS);
        expect([{ ...said(f), kind: f.kind }, x.origin], `${i} ${x.tag}`).toEqual([{ ...said(want.new[x.tag]), kind: want.new[x.tag].kind }, want.new[x.tag].origin]);
        fresh++;
      }
      expect([...ai.matched.keys()].sort(), String(i)).toEqual(Object.keys(want.again).sort());
      expect(Object.keys(foundFor(ai, c.things.map((t) => t.id))).length, String(i)).toBe(c.why ? 0 : ai.matched.size);
      for (const [thing, x] of ai.matched) {
        const t = c.things.find((y) => y.id === thing)!, f = formOfMatch(recOf(t), x), w = want.again[thing];
        expect([said(f), f.kind], `${i} ${thing}`).toEqual([said({ ...w, object: t.name }), t.kind]);
        expect(w.object).toBe(t.name);
        if (!KINDS.includes(x.kind) || x.kind === t.kind) expect(w.kind, `${i} ${thing}`).toBe(f.kind);
        again++;
      }
    });
    expect(Math.min(fresh, again)).toBeGreaterThan(300);
  });

  it("確信度の書き方・選べる値・一度に扱う数", () => {
    expect(scores.map(scoreText)).toEqual(py.scores);
    expect([LEASTS, SURES, readScores(null).sure, ASK_OVER, MOST_AT_ONCE]).toEqual([py.least, py.sure, py.first, py.ask, py.most]);
  });
});
