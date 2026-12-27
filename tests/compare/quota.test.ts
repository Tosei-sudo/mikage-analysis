// 入力の部品「年間撮像上限」のページ側の決まり（src/dash/quota.ts）を、書くときに決める MIKAGE（core/request/quota.py の
// plan_move・plan_set）と比べる。上限の形は MIKAGE がページに渡すもの（core/dash_inputs/quota.py の _quota_value）をそのまま使う。
// 言葉が違う所（中身は同じ）: 移す元に配分がない・残りがないとき、ページはドラッグ中に短く言う（ZERO・NO_SHARE）。
import { describe, expect, it } from "vitest";
import { type QuotaRow, afterMove, capacityOf, dropWord, firstScenes, movableFrom, poolOf, sameTeam, scenesProblem, shareChanges, shareDraft, teamWord } from "../../src/dash/quota";
import { mikageDir, runPython } from "./py";
import { quotaCaseOf } from "./request-cases";
import { rng } from "./request-run";

interface Plan { problem?: string; after?: Record<string, number | null>; left?: Record<string, number> }

const TEAMS = [["全体", 0, true], ["第1班", 1, true], ["第3班", 2, true], ["第2班", 1, true], ["旧班", 1, false]].map(([name, depth, active]) => ({ name, depth, active }));
const cases = Array.from({ length: 300 }, (_, i) => quotaCaseOf(20_000 + i)).filter((c) => c.quotas !== null).map((c) => ({ start: c.start, quotas: c.quotas, teams: TEAMS }));
/** 今ある言葉の違い: 当初の消費が 0 のとき、MIKAGE は「・当初 0 枚」を言わない。 */
const mikageWord = (problem: string) => problem.replace("・当初 0 枚", "");
/** 当初の消費が上限を超える年は、MIKAGE は配分できる枚数を負の数で言い、合計 0 でも断る（ページは 0 枚と言い、合計 0 は送れる）。ここは比べない。 */
const spentPast = (q: QuotaRow) => q.initial > q.limit!;
const ask = <T>(input: unknown[]) => runPython<T[]>("quota_py.py", input)!;

describe.skipIf(!mikageDir())("年間撮像上限の配分（MIKAGE と同じ答え）", () => {
  const rows = mikageDir() ? ask<QuotaRow[]>(cases) : [];
  const all = rows.flatMap((quotas, i) => quotas.map((q, at) => ({ q, at, i }))).filter((x) => x.q.limit !== null);

  it("場面に、配分のあるもの・ないもの・残りのないもの・当初の消費があるものが入っている", () => {
    expect(all.length).toBeGreaterThan(250);
    for (const has of [(q: QuotaRow) => q.shared, (q: QuotaRow) => !q.shared, (q: QuotaRow) => q.pools.some((p) => p.remaining <= 0), (q: QuotaRow) => q.initial > 0]) {
      expect(all.filter((x) => has(x.q)).length).toBeGreaterThan(10);
    }
  });

  it("移す: できる・できない・理由と、移した後の残り", () => {
    const r = rng(1);
    const tries = all.flatMap(({ q, at, i }) => Array.from({ length: 8 }, () => {
      const names = ["", ...q.teams.map((t) => t.team)];
      const from = r.pick(names), to = r.pick(names);
      const left = poolOf(q, from)?.remaining ?? 0;
      return { ...cases[i], ask: "move", at, q, from, to, scenes: r.pick([String(firstScenes(q, from)), "1", String(left), String(left + 1), String(r.int(1, 30)), "0", "", "-3", "多め"]) };
    }));
    const got = ask<Plan>(tries.map(({ q: _q, ...t }) => t));
    const seen = { ok: 0, zero: 0, noShare: 0, over: 0, same: 0, whole: 0 };
    tries.forEach(({ q, from, to, scenes }, n) => {
      const py = got[n], at = `${n} ${JSON.stringify([q.label, from, to, scenes])}`;
      const problem = scenesProblem(q, from, to, scenes);
      expect(problem === "", at).toBe(py.problem === undefined);
      const whole = /^\d+$/.test(scenes) && Number(scenes) > 0;
      if (!problem) {
        seen.ok++;
        const after = afterMove(q, from, to, Number(scenes));
        // 書いた後に数え直した残り。配分のないチームへは、そのチームの撮像も新しい配分へ移るので移す元だけ見る（ページの見込みは移した枚数だけ）
        if (poolOf(q, to) && q.shared) expect([after.from, after.to], at).toEqual([py.left![from], py.left![to]]);
        else expect(after.to - after.toBefore, at).toBe(Number(scenes));
      } else if (sameTeam(from, to)) {
        seen.same++;
        if (whole) expect(problem, at).toBe(py.problem);
      } else if (!poolOf(q, from)) {
        seen.noShare++;
        if (whole) expect(py.problem, at).toMatch(new RegExp(`^${problem}（.+から使用）$`));
      } else if (!movableFrom(q, from)) {
        seen.zero++;
        if (whole) expect([problem, py.problem], at).toEqual([`「${teamWord(from)}」に残りなし`, `移せるのは「${teamWord(from)}」の残り 0 枚まで`]);
      } else {
        seen[whole ? "over" : "whole"]++;
        expect(dropWord(q, from, to).ok, at).toBe(true);
        expect(problem, at).toBe(py.problem);
      }
    });
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(50);
  });

  it("設定: 送るもの（変わったチームだけ）・合計の上限・理由", () => {
    const r = rng(2);
    const tries = all.filter((x) => !spentPast(x.q)).flatMap(({ q, at, i }) => Array.from({ length: 6 }, () => {
      const draft = shareDraft(q);
      for (const t of q.teams) if (r.chance(0.5)) draft[t.team] = r.pick(["", "0", " 5 ", String(r.int(0, 12)), String(capacityOf(q)), r.chance(0.2) ? "多め" : "3", r.chance(0.2) ? "-1" : "4"]);
      const wanted = Object.fromEntries(Object.entries(draft).map(([t, v]) => [t, v.trim() === "" ? null : v.trim()]));
      return { ...cases[i], ask: "set", at, q, draft, wanted };
    }));
    const got = ask<Plan>(tries.map(({ q: _q, draft: _d, ...t }) => t));
    const seen = { ok: 0, over: 0, wrong: 0 };
    tries.forEach(({ q, draft }, n) => {
      const { changes, problem } = shareChanges(q, draft), py = got[n], at = `${n} ${q.label} ${JSON.stringify(draft)}`;
      if (problem) expect(mikageWord(problem), at).toBe(py.problem);
      else expect(changes, at).toEqual(py.after);
      seen[!problem ? "ok" : problem.startsWith("配分の合計") ? "over" : "wrong"]++;
    });
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(50);
  });
});
