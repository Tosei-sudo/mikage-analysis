// 表示の部品「上限シミュレーション」の表と言葉（src/dash/limit-sim.ts）を MIKAGE の画面（mikage/ui/limit_sim_dialog.py）と比べる:
// 設定の値の表・入れた上限の読み方・合計（差と、悪くなった色）・日ごと・期限切れ・状態の行・列の題・説明。場面は乱数で作る。
// 割り当ての計算そのものは tests/compare/request-simulate.test.ts、軌道は request-orbit.test.ts。「撮れそうにない依頼」は MIKAGE にない。
// 比べないもの: 全角の数字（MIKAGE は「５」を 5 と読む。ページは数でないとみなして上限なし）。
import { beforeAll, describe, expect, it } from "vitest";
import {
  DAY_COLUMNS, DEFAULT_DAYS, EXPIRED_COLUMNS, HINT, MOST_DAYS, SYSTEM_COLUMNS, changesOf, dayRows, doneText, expiredRows, rowsChanged, summaryRows, systemRows,
} from "../../src/dash/limit-sim";
import type { Day } from "../../src/request/py";
import { CATEGORIES } from "../../src/request/rows";
import { changedSystems, simulate } from "../../src/request/simulate";
import { exportSystemsOf } from "../../src/request/systems";
import { mikageDir, runPython } from "./py";
import { caseOf, historyOf, quotaDataOf, requestOf, satOf } from "./request-cases";
import { rng } from "./request-run";

interface PyCase {
  rows: [boolean, ...string[]][]; changes: Record<string, [boolean, number | null, number | null, Record<string, number>]>; status: string;
  summary: string[][]; worse: (boolean | null)[]; days: string[][]; expired: string[][];
}
interface Py { hint: string; days: number; range: [number, number]; columns: string[][]; cases: PyCase[] }

const TEXTS = ["", " ", "0", "3", " 4 ", "2.9", "-1", "1e1", "+5", "abc", "1,000", "12件", "nan"];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function given(seed: number): Record<string, any> {
  const r = rng(seed + 9000);
  return {
    ...(caseOf(seed) as Record<string, any>), problem: r.pick(["", "", "衛星の障害情報の取得に失敗: x"]), notes: r.some(["雲量予報の取得に失敗: y", "年間撮像上限の取得に失敗: z"]),
    // 件数上限・枚数上限・区分ごとの枠に入れる文字（null は設定の値のまま）
    typed: Array.from({ length: 3 }, () => ({ use: r.chance(0.8), texts: Array.from({ length: 2 + CATEGORIES.length }, () => (r.chance(0.5) ? null : r.pick(TEXTS))) })),
  };
}

describe.skipIf(!mikageDir())("上限シミュレーションの表と言葉（MIKAGE と同じ答え）", () => {
  const cases = Array.from({ length: 200 }, (_, i) => given(12000 + i));
  let py: Py;
  beforeAll(() => { py = runPython<Py>("limit_sim_py.py", cases)!; }, 120_000);

  it("説明・日数・列の題", () => {
    expect([HINT, DEFAULT_DAYS, [1, MOST_DAYS]]).toEqual([py.hint, py.days, py.range]);
    expect([SYSTEM_COLUMNS, DAY_COLUMNS, EXPIRED_COLUMNS]).toEqual(py.columns);
  });

  it("設定の値の表、入れた上限、試算の 3 つの表、状態の行", () => {
    let worse = 0, better = 0, expired = 0;
    cases.forEach((c, i) => {
      const at = `種 ${c.seed}`, want = py.cases[i], systems = exportSystemsOf(c.systems, []), rows = systemRows(systems);
      expect(rows.map((x) => [x.use, x.label, x.count, x.scenes, ...CATEGORIES.map((k) => x.quota[k])]), at).toEqual(want.rows);
      expect(rowsChanged(rows, systems), at).toBe(false);
      const typed = rows.map((x, k) => {
        const t = c.typed[k], text = (n: number, now: string): string => t.texts[n] ?? now;
        return { ...x, use: t.use, count: text(0, x.count), scenes: text(1, x.scenes), quota: Object.fromEntries(CATEGORIES.map((q, n) => [q, text(2 + n, x.quota[q])])) };
      });
      const changes = changesOf(typed);
      expect(Object.fromEntries([...changes].map(([k, v]) => [k, [v.enabled, v.count, v.scenes, v.quota]])), at).toEqual(want.changes);

      const requests = c.requests.map(requestOf), start = c.start as Day, now = Date.now();
      const run = { clouds: null, history: c.history.map(historyOf), quotas: c.quotas ? quotaDataOf(c.quotas) : null, now };
      const base = simulate(requests, start, c.days, systems, c.sats.map(satOf), run);
      const trial = simulate(requests, start, c.days, changedSystems(systems, changes), c.sats.map(satOf), run);
      const sums = summaryRows(base, trial);
      expect(sums.map((x) => [x.label, String(x.base), String(x.trial), x.diff]), at).toEqual(want.summary);
      expect(sums.map((x) => x.worse), at).toEqual(want.worse);
      expect(dayRows(trial, new Map(systems.map((s) => [s.system, s.label]))).map((x) => x.cells.map(String)), at).toEqual(want.days);
      expect(expiredRows(trial).map((x) => x.cells), at).toEqual(want.expired);
      expect(doneText(start, c.days, requests.length, systems.length, [...c.notes, ...(c.problem ? [c.problem] : [])]), at).toBe(want.status);
      worse += sums.filter((x) => x.worse === true).length;
      better += sums.filter((x) => x.worse === false).length;
      expired += trial.expired.length;
    });
    expect(Math.min(worse, better, expired)).toBeGreaterThan(50);
  });
});
