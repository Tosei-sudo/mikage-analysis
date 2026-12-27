// 表示の部品「対象物の流れ」（src/dash/views/obs-flow.ts）と観測記録の見方（src/dash/obs.ts の obsRows）を、MIKAGE の流れ
// （core/obs/flows.py の flows・away_ids）と比べる。乱数で作った記録を、TS は表の列（MIKAGE の属性名・日時は表示の文字）で読む。
// 比べないもの: 撮像日時のない記録（MIKAGE は作成日時の所に、ページは最後に置く）。
import { beforeAll, describe, expect, it } from "vitest";
import { setZone, valueText } from "../../src/core/zone";
import { pathOf } from "../../src/obs/title";
import { MOVE_METRES, SIZES, SPANS, STRETCHES, TURN_MORE, chipQuery, distanceText, flowColumns, flowRecords, flowsOf, metres, thingsOf } from "../../src/dash/views/obs-flow";
import { mikageDir, runPython } from "./py";
import { rng } from "./request-run";

interface Rec { id: string; image: string; t: number; object: string; name: string; kind: string; activity: string; present: boolean; unseen: string; lon: number; lat: number; created: number; deleted: number | null }
interface PyFlow { who: string; name: string; kind: string; last: number; distance: number; seen: number; steps: number; records: [string, string, string, number | null][] }
interface Py { cases: PyFlow[][]; far: number[]; words: string[]; move: number; sizes: [number, number]; spans: [number, number]; stretches: string[] }

const MS = Date.parse("2026-12-01T00:00:00Z");
const COLS = ["OBS_ID", "OBJECT_ID", "OBJECT_NAME", "KIND", "IMAGE_TIME", "PRESENT", "UNSEEN_REASON", "ACTIVITY", "DELETED_AT", "IMAGE_ID", "SHAPE"];
const KINDS = ["", "船舶", "船舶 > 貨物船", "船舶 > 貨物船 > 〇〇級", "船舶 > 支援船"];

function caseOf(seed: number): Rec[] {
  const r = rng(seed);
  const things = Array.from({ length: r.int(1, 6) }, (_, i) => ({ id: `T${i}`, lon: r.pick([139.7, -179.999, 0]) + r.next() * 0.1, lat: r.pick([35.3, -60, 0]) + r.next() * 0.1 }));
  return Array.from({ length: r.int(1, 45) }, (_, i) => {
    const t = r.pick(things);
    if (r.chance(0.5)) {
      const step = r.pick([0.0001, 0.0003, 0.002, 0.3]);
      t.lon += (r.next() - 0.5) * step;
      t.lat += (r.next() - 0.5) * step;
    }
    const image = r.int(0, 25);
    const unseen = r.chance(0.15) ? r.pick(["雲", "霞", "不可"]) : "";
    // 同じ画像（同じ時刻）の記録は作った順。表の行も作った順に並ぶ
    return { id: `R${i}`, image: `IMG${image}`, t: MS + image * 40_000_000, object: t.id, name: r.pick(["", `船 ${t.id}`, "あさひ"]), kind: r.pick(KINDS), activity: r.pick(["", "停泊", "航行"]),
      present: !unseen && r.chance(0.6), unseen, lon: t.lon, lat: t.lat, created: MS + i * 1000, deleted: r.chance(0.08) ? MS : null };
  });
}
const rowOf = (o: Rec): unknown[] => [o.id, o.object, o.name || null, o.kind || null, valueText(o.t), o.unseen ? null : o.present ? 1 : 0, o.unseen || null, o.activity || null,
  o.deleted === null ? null : valueText(o.deleted), o.image, `POINT (${o.lon} ${o.lat})`];
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, b * 1e-9);

describe.skipIf(!mikageDir())("対象物の流れ（MIKAGE と同じ答え）", () => {
  const cases = Array.from({ length: 200 }, (_, i) => caseOf(700 + i));
  const r = rng(5);
  const place = (): [number, number] => [r.next() * 360 - 180, r.next() * 170 - 85];
  const pairs = Array.from({ length: 400 }, () => {
    const a = place(), d = r.pick([0, 1e-5, 1e-2, 1, 400]);
    return [a, d === 400 ? place() : [a[0] + (r.next() - 0.5) * d, a[1] + (r.next() - 0.5) * d]] as [[number, number], [number, number]];
  });
  let py: Py;
  beforeAll(() => {
    setZone("jst");
    py = runPython<Py>("obs_flow_py.py", { cases, pairs })!;
  });

  it("状態（在・消失・不在・不可）・活動・名前・種別・動いた距離", () => {
    const cols = flowColumns(COLS);
    const seen = new Map<string, number>();
    let deeper = 0, moves = 0, unnamed = 0;
    cases.forEach((c, i) => {
      const { list, records } = flowRecords(COLS, c.map(rowOf), cols);
      const things = thingsOf(list);
      // 最後の記録が新しい順（同じ時刻は名前の順で、並べ方が違う: ページは日本語の並び、MIKAGE は文字の番号）
      expect(things.map((t) => t.last), `場面 ${i}`).toEqual(py.cases[i].map((f) => f.last));
      const mine = new Map(flowsOf(list, records, things.map((t) => t.who)).map((f) => [f.who, f]));
      expect(mine.size, `場面 ${i}`).toBe(py.cases[i].length);
      for (const f of py.cases[i]) {
        const got = mine.get(f.who)!, at = `場面 ${i} ${f.who}`;
        expect([got.last, got.records.filter((x) => x.state === "在").length], at).toEqual([f.last, f.seen]);
        // 名前: 今ある違い。最後の記録に名前がないとき、MIKAGE は最後に書いた名前、ページは ID
        const top = c.find((o) => o.id === f.records[f.records.length - 1][0])!;
        if (top.name || f.name === f.who) expect(got.name, at).toBe(f.name);
        else {
          expect(got.name, at).toBe(f.who);
          unnamed++;
        }
        expect(got.records.map((x) => [x.id, x.state, x.activity]), at).toEqual(f.records.map((x) => x.slice(0, 3)));
        got.records.forEach((x, k) => {
          const far = f.records[k][3];
          expect(x.moved === null ? far : near(x.moved, far!), `${at} ${x.id} ${x.moved} ${far}`).toBe(x.moved === null ? null : true);
          seen.set(x.state, (seen.get(x.state) ?? 0) + 1);
        });
        expect(got.records.filter((x) => x.moved !== null && x.moved > MOVE_METRES).length, at).toBe(f.steps);
        moves += f.steps;
        // 種別: ページは最後に書いた種別。MIKAGE は、同じ道をもっと深く読んだ記録があればそちら
        const own = pathOf(got.kind), theirs = pathOf(f.kind);
        expect(theirs.slice(0, own.length), at).toEqual(own);
        if (theirs.length > own.length) deeper++;
      }
    });
    for (const s of ["在", "消失", "不在", "不可"]) expect(seen.get(s), s).toBeGreaterThan(100);
    expect(moves).toBeGreaterThan(100);
    expect([deeper, unnamed].every((n) => n > 10), `${deeper}・${unnamed}`).toBe(true);
  });

  it("2 点の距離と、動いたとみなす距離", () => {
    pairs.forEach(([a, b], i) => expect(Math.abs(metres(a, b) - py.far[i]), JSON.stringify([a, b])).toBeLessThan(Math.max(1e-6, py.far[i] * 1e-7)));
    expect(MOVE_METRES).toBe(py.move);
    // 言葉は 10 km まで同じ（10 km 以上、MIKAGE の流れは「12 km」、ページは「12.0 km」）
    const short = py.far.map((m, i) => [m, py.words[i]] as const).filter(([m]) => m < 9_950);
    expect(short.length).toBeGreaterThan(200);
    for (const [m, word] of short) expect(distanceText(m), String(m)).toBe(word);
  });

  it("切り出しの問いは、MIKAGE が受け取る大きさ・広さ・明るさの合わせ方の中（丸められない）", () => {
    expect(STRETCHES.map(([k]) => k)).toEqual(py.stretches);
    const c = cases[0], { records } = flowRecords(COLS, c.map(rowOf), flowColumns(COLS));
    const x = [...records.values()][0];
    for (const [size] of SIZES) for (const [span] of SPANS) for (const turned of [false, true]) for (const ratio of [1, 2, 4]) {
      const q = chipQuery(x, span === "auto" ? 60 : span, size * ratio, turned)!;
      expect(q.size).toBeGreaterThanOrEqual(py.sizes[0]);
      expect(q.size).toBeLessThanOrEqual(py.sizes[1]);
      expect(q.span).toBeGreaterThanOrEqual(py.spans[0]);
      expect(q.span).toBeLessThanOrEqual(py.spans[1]);
      expect(q.span).toBeCloseTo((span === "auto" ? 60 : span) * (turned ? TURN_MORE : 1), 1);
    }
  });
});
