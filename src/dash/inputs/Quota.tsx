// 入力「年間撮像上限」: 上限ごとの撮像済み・見込み・残り・ペースと、チームの配分・使用・残り。チームの残りを別のチームへ
// ドラッグして、枚数と理由で「移す」（tsudo 2026-12-19: 案 7 「年間上限の調整」、確認カード「この方針で作る」）。
// 「配分を設定…」でその年の配分をまとめて。下に配分の記録。数え方・決まりは MIKAGE（mikage/input/quota。core/request/quota.py）。
// ドラッグはマウス・ペン・タッチ（pointer）。大画面は見るだけ。
import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { outside } from "../../core/look";
import { Bar, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../../core/esri.js";
import { written } from "../input-api";
import {
  type QuotaList, type QuotaRow, type QuotaTeam, afterMove, barOf, capacityOf, dropWord, firstScenes, logTime, movableFrom, paceWord,
  poolOf, scenesProblem, shareChanges, shareDraft, teamWord, yearWord,
} from "../quota";
import { type InputProps, WALL_NOTE, useAct } from "./common";

/** ドラッグと見る動きの大きさ（px）。 */
const DRAG_PX = 6;

interface Drag {
  quota: number;
  from: string;
  x: number;
  y: number;
  over: string | null;
  word: string;
  ok: boolean;
}

interface Moving {
  quota: QuotaRow;
  from: string;
  to: string;
  scenes: string;
  reason: string;
}

interface Setting {
  quota: QuotaRow;
  draft: Record<string, string>;
  reason: string;
}

interface StoreState {
  label: string;
  shares: boolean;
  log: boolean;
}

/** 帯（撮像済み 緑・見込み 青）。 */
function Meter({ used, pending, whole, className, title }: { used: number; pending: number; whole: number | null; className?: string; title?: string }) {
  const b = barOf(used, pending, whole);
  return (
    <div className={cn("quotaMeter flex h-2.5 w-full overflow-hidden rounded-full bg-muted", b.over && "ring-1 ring-destructive/60", className)} title={title}>
      <div className="h-full bg-green-600" style={{ width: `${b.used}%` }} />
      <div className="h-full bg-blue-400" style={{ width: `${b.pending}%` }} />
    </div>
  );
}

const left = (n: number | null | undefined, share: number | null | undefined) =>
  n === null || n === undefined ? "" : n < 0 ? "text-destructive" : share && n <= share * 0.1 ? "text-orange-600" : "";

export function QuotaInput({ state, wall, call }: InputProps) {
  const stores = (state.stores as StoreState[] | undefined) ?? [];
  const years = (state.years as number[] | undefined) ?? [-1, 0, 1];
  const canMove = state.canMove === true && !wall;
  const [store, setStore] = useState(stores[0]?.label ?? "");
  const [year, setYear] = useState(0);
  const [sensor, setSensor] = useState("");
  const [list, setList] = useState<QuotaList | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);
  const [setting, setSetting] = useState<Setting | null>(null);
  const act = useAct();
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; quota: number; from: string; id: number } | null>(null);
  const asked = useRef(0);
  const seen = written.value.at;

  const load = () => void act.run(async () => {
    const n = ++asked.current;
    const v = await call<QuotaList>("list", { store, year, sensor });
    if (n === asked.current) setList(v);
  });
  useEffect(load, [seen, store, year, sensor]); // eslint-disable-line react-hooks/exhaustive-deps

  const editable = Boolean(list?.editable) && canMove;
  const why = !list || editable ? "" : wall ? WALL_NOTE : list.year < 0 ? "去年の配分は見るだけ"
    : !list.shares ? "チームの配分の表なし（見るだけ。管理者に連絡: requestStores[].quotaShares）" : "配分を移すのは撮像計画の担当（年間撮像上限…）だけ";

  // ---- ドラッグ（チームの残りを別のチームの行へ） ----
  const rowAt = (x: number, y: number): { quota: number; team: string } | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-team]");
    if (!el || !root.current?.contains(el)) return null;
    return { quota: Number(el.dataset.quota), team: el.dataset.team ?? "" };
  };
  const down = (e: ReactPointerEvent<HTMLElement>, quota: number, from: string) => {
    if (!editable || !list || !movableFrom(list.quotas[quota], from) || e.button !== 0 || act.busy) return;
    start.current = { x: e.clientX, y: e.clientY, quota, from, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveTo = (e: ReactPointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId || !list) return;
    if (!drag && Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_PX) return;
    const at = rowAt(e.clientX, e.clientY);
    const over = at && at.quota === s.quota ? at.team : null;
    const d = over !== null ? dropWord(list.quotas[s.quota], s.from, over) : null;
    setDrag({ quota: s.quota, from: s.from, x: e.clientX, y: e.clientY, over, word: d?.word ?? "", ok: Boolean(d?.ok) });
  };
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    start.current = null;
    const d = drag;
    setDrag(null);
    if (!d || !list) return;
    const at = rowAt(e.clientX, e.clientY);
    if (!at || at.quota !== s.quota || at.team === s.from) return;
    const q = list.quotas[s.quota];
    const w = dropWord(q, s.from, at.team);
    if (!w.ok) {
      status(w.word, "warn");
      return;
    }
    act.setError("");
    setMoving({ quota: q, from: s.from, to: at.team, scenes: String(firstScenes(q, s.from)), reason: "" });
  };
  const cancel = () => {
    start.current = null;
    setDrag(null);
  };

  const after = async (v: { ok: boolean; text: string }) => {
    status(v.text, v.ok ? undefined : "warn");
    const n = ++asked.current;
    const next = await call<QuotaList>("list", { store, year, sensor });
    if (n === asked.current) setList(next);
  };
  // 窓は通ってから閉じる（通らなければ、打った枚数・理由を残して窓にわけを出す）
  const closeDialog = () => {
    setMoving(null);
    setSetting(null);
    act.setError("");
  };
  const sendMove = (m: Moving) => void act.run(async () => {
    const v = await call<{ ok: boolean; text: string }>("move", {
      store, year, sensor: m.quota.sensor, mode: m.quota.mode, from: m.from, to: m.to, scenes: Number(m.scenes.trim()), reason: m.reason.trim(),
    });
    setMoving(null);
    await after(v);
  });
  const sendSet = (s: Setting) => void act.run(async () => {
    const { changes } = shareChanges(s.quota, s.draft);
    const v = await call<{ ok: boolean; text: string }>("set", { store, year, sensor: s.quota.sensor, mode: s.quota.mode, shares: changes, reason: s.reason.trim() });
    setSetting(null);
    await after(v);
  });

  // ---- 見せ方 ----
  const rowProps = (qi: number, team: string, from: boolean) => ({
    "data-quota": qi,
    "data-team": team,
    onPointerDown: from ? (e: ReactPointerEvent<HTMLElement>) => down(e, qi, team) : undefined,
    onPointerMove: moveTo,
    onPointerUp: up,
    onPointerCancel: cancel,
    title: from ? "ドラッグで別のチームへ配分を移す" : undefined,
    className: cn(
      "quotaTeam grid grid-cols-[minmax(6rem,11rem)_minmax(4rem,1fr)_3.5rem_3.5rem_minmax(4.5rem,auto)] items-center gap-x-2 rounded px-1 py-0.5",
      from && "cursor-grab touch-none select-none hover:bg-muted/60",
      drag && drag.quota === qi && drag.from === team && "opacity-50",
      drag && drag.quota === qi && drag.over === team && drag.from !== team
        && (drag.ok ? "outline-2 outline-dashed outline-primary bg-primary/10" : "outline-2 outline-dashed outline-destructive/70 bg-destructive/5"),
    ),
  });

  const teamRow = (q: QuotaRow, qi: number, t: QuotaTeam) => {
    const pool = t.share !== null ? poolOf(q, t.team) : null;
    const from = editable && movableFrom(q, t.team);
    const parent = poolOf(q, t.pool);
    return (
      <div key={t.team} {...rowProps(qi, t.team, from)}>
        <div className="overflow-hidden text-ellipsis whitespace-nowrap" style={{ paddingLeft: `${t.depth}rem` }}>{t.team}</div>
        {pool ? (
          <>
            <Meter used={pool.used} pending={pool.pending} whole={pool.share} title={`撮像済み ${pool.used}・見込み ${pool.pending}（配分 ${pool.share}）`} />
            <span className="text-right tabular-nums">{pool.share}</span>
            <span className="text-right tabular-nums" title={`撮像済み ${pool.used}・見込み ${pool.pending}`}>{pool.used + pool.pending}</span>
            <span className={cn("quotaLeft text-right font-semibold tabular-nums", left(pool.remaining, pool.share))}>{pool.remaining}</span>
          </>
        ) : (
          <>
            <Meter className="h-1.5 opacity-70" used={t.ownUsed} pending={t.ownPending} whole={parent?.share ?? null} title={`撮像済み ${t.ownUsed}・見込み ${t.ownPending}`} />
            <span className="text-right text-muted-foreground">—</span>
            <span className="text-right tabular-nums text-muted-foreground" title={`撮像済み ${t.ownUsed}・見込み ${t.ownPending}`}>{t.ownUsed + t.ownPending}</span>
            <span className="overflow-hidden text-ellipsis whitespace-nowrap text-right text-[11px] text-muted-foreground">{t.pool ? `${t.pool}の配分から` : "未配分から"}</span>
          </>
        )}
      </div>
    );
  };

  const quotaCard = (q: QuotaRow, qi: number) => {
    const rest = poolOf(q, "");
    return (
      <section key={`${q.sensor}\t${q.mode}`} className="quotaCard flex flex-col gap-1 rounded-lg border bg-background p-2" data-quota-label={q.label}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold">{q.label}</span>
          <span className="text-xs text-muted-foreground">
            {q.limit === null ? "上限なし（数えるだけ）" : `${q.period}・上限 ${q.limit} 枚`}{q.note && !(q.limit === null && q.note.startsWith("上限なし")) ? `・${q.note}` : ""}
          </span>
          <div className="ml-auto flex items-baseline gap-2 text-xs">
            {q.limit === null ? (
              <span>撮像済み <b className="text-sm tabular-nums">{q.used}</b> 枚{q.pending ? `・見込み ${q.pending} 枚` : ""}</span>
            ) : (
              <>
                {q.pace !== null ? (
                  <span className="quotaPace" title={q.paceText}>ペース <b className={cn("text-sm tabular-nums", q.ahead && "text-orange-600")}>{paceWord(q.pace)}</b></span>
                ) : <span className="text-muted-foreground">まだ始まっていない年</span>}
                {q.ahead ? <Badge variant="outline" className="border-amber-300 bg-amber-50 font-normal text-amber-700">ペースより早い</Badge> : null}
                <span className="quotaRest">残り <b className={cn("text-sm tabular-nums", left(q.remaining, q.limit))}>{q.remaining}</b> 枚</span>
                {editable ? (
                  <Button size="xs" variant="outline" className="quotaSet" disabled={act.busy} onClick={() => { act.setError(""); setSetting({ quota: q, draft: shareDraft(q), reason: "" }); }}>配分を設定…</Button>
                ) : null}
              </>
            )}
          </div>
        </div>
        {q.limit !== null ? (
          <>
            <Meter className="h-3" used={q.consumed} pending={q.pending} whole={q.limit}
              title={`${q.initial ? `当初 ${q.initial}・` : ""}撮像済み ${q.used}・見込み ${q.pending}・残り ${q.remaining}${q.uncounted ? `（数えない ${q.uncounted}）` : ""}`} />
            <div className="quotaTeams mt-0.5 flex flex-col text-xs">
              <div className="grid grid-cols-[minmax(6rem,11rem)_minmax(4rem,1fr)_3.5rem_3.5rem_minmax(4.5rem,auto)] gap-x-2 px-1 text-[11px] text-muted-foreground">
                <span>チーム</span><span>撮像済み・見込み</span><span className="text-right">配分</span><span className="text-right">使用</span><span className="text-right">残り</span>
              </div>
              {q.teams.map((t) => teamRow(q, qi, t))}
              {rest ? (
                <div {...rowProps(qi, "", editable && movableFrom(q, ""))}>
                  <div className="text-muted-foreground">{teamWord("")}</div>
                  <Meter used={rest.used} pending={rest.pending} whole={rest.share} title={`撮像済み ${rest.used}・見込み ${rest.pending}（未配分 ${rest.share}）`} />
                  <span className="text-right tabular-nums text-muted-foreground">{rest.share}</span>
                  <span className="text-right tabular-nums text-muted-foreground" title={q.noTeam && (q.noTeam.used || q.noTeam.pending) ? `チームなしの撮像 ${q.noTeam.used + q.noTeam.pending} を含む` : undefined}>{rest.used + rest.pending}</span>
                  <span className={cn("quotaLeft text-right font-semibold tabular-nums", left(rest.remaining, rest.share))}>{rest.remaining}</span>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </section>
    );
  };

  if (!list) return act.error ? <Notice tone="bad">{act.error}</Notice> : <Spinner />;
  const m = moving;
  const mProblem = m ? scenesProblem(m.quota, m.from, m.to, m.scenes) : "";
  const mAfter = m && !mProblem ? afterMove(m.quota, m.from, m.to, Number(m.scenes.trim())) : null;
  const s = setting;
  // 上限のあるものが先（上限なし: 数えるだけは後ろ）
  const shown = [...list.quotas.keys()].sort((a, b) => Number(list.quotas[a].limit === null) - Number(list.quotas[b].limit === null) || a - b);
  const sCheck = s ? shareChanges(s.quota, s.draft) : null;

  return (
    <div ref={root} className="quotaPart flex h-full min-h-[18rem] flex-col gap-1.5 text-sm">
      <Bar className="shrink-0">
        {stores.length > 1 ? (
          <NativeSelect size="sm" value={store} aria-label="保存先" onChange={(e) => setStore(e.target.value)}>
            {stores.map((x) => <NativeSelectOption key={x.label} value={x.label}>{x.label}</NativeSelectOption>)}
          </NativeSelect>
        ) : null}
        <span className="text-xs text-muted-foreground">年</span>
        <NativeSelect size="sm" value={String(year)} aria-label="年" onChange={(e) => setYear(Number(e.target.value))}>
          {years.map((y) => <NativeSelectOption key={y} value={String(y)}>{y === list.year ? yearWord(y, list.day) : yearWord(y)}</NativeSelectOption>)}
        </NativeSelect>
        <span className="text-xs text-muted-foreground">センサー</span>
        <NativeSelect size="sm" value={sensor} aria-label="センサー" onChange={(e) => setSensor(e.target.value)}>
          <NativeSelectOption value="">すべて</NativeSelectOption>
          {list.sensors.map((x) => <NativeSelectOption key={x} value={x}>{x}</NativeSelectOption>)}
        </NativeSelect>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={load}><RefreshCwIcon /></Button>
        {act.busy ? <Spinner className="size-3" /> : null}
        {editable ? <Note className="text-xs">チームの残りを別のチームへドラッグで配分を移す</Note> : null}
      </Bar>
      {list.problems.map((x) => <Notice key={x} tone="warn">{x}</Notice>)}
      {why ? <Note className="text-xs">{why}</Note> : null}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-auto">
        {shown.map((i) => quotaCard(list.quotas[i], i))}
        {!list.quotas.length ? <Note className="py-1">年間撮像上限なし（MIKAGE の「年間撮像上限…」で入れる）</Note> : null}
        <div className="quotaLog mt-1 border-t pt-1.5">
          <div className="text-xs font-semibold">配分の記録</div>
          {list.log.length ? (
            <ul className="flex flex-col gap-0.5 text-xs">
              {list.log.map((x, i) => (
                <li key={`${x.at}\t${i}`} className="flex gap-2">
                  <span className="shrink-0 text-muted-foreground tabular-nums">{logTime(x.at)} {x.actor}</span>
                  <span>{x.text}</span>
                </li>
              ))}
            </ul>
          ) : <Note className="text-xs">{stores.find((x) => x.label === list.store)?.log === false ? "配分の記録の表なし" : "この年の記録なし"}</Note>}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 text-[11px] text-muted-foreground">
        <span><span className="text-green-600">●</span> 撮像済み <span className="text-blue-400">●</span> 見込み</span>
        <span className="ml-auto">まとめの撮像は先頭の依頼のチームに数える</span>
      </div>
      {drag ? createPortal(
        <div className="quotaGhost pointer-events-none fixed z-50 flex max-w-72 flex-col gap-0.5" style={{ left: drag.x + 12, top: drag.y + 8 }}>
          <div className="rotate-[-2deg] rounded-md border bg-background px-2.5 py-1.5 text-sm shadow-xl">
            {teamWord(drag.from)}の残り {list.quotas[drag.quota] ? poolOf(list.quotas[drag.quota], drag.from)?.remaining : ""} 枚
          </div>
          {drag.word ? <span className={cn("w-fit rounded px-1.5 py-0.5 text-[11px]", drag.ok ? "bg-primary text-primary-foreground" : "bg-destructive text-white")}>{drag.word}</span> : null}
        </div>,
        outside(),
      ) : null}
      {m ? (
        <Dialog open onOpenChange={(v) => { if (!v) closeDialog(); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>配分を移す</DialogTitle>
              <DialogDescription>{m.quota.label}・{m.quota.period}</DialogDescription>
            </DialogHeader>
            <div className="text-sm">
              {teamWord(m.from)}（残り {poolOf(m.quota, m.from)?.remaining ?? 0}）→ {teamWord(m.to)}（{poolOf(m.quota, m.to) ? `残り ${poolOf(m.quota, m.to)!.remaining}` : "配分なし"}）
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">枚数</span>
              <Input className="h-8 w-20 text-right" inputMode="numeric" value={m.scenes} autoFocus aria-label="移す枚数" onChange={(e) => setMoving({ ...m, scenes: e.target.value })} />
              <span className="text-xs text-muted-foreground">理由</span>
              <Input className="h-8 flex-1" value={m.reason} placeholder="臨時の増加など" aria-label="移す理由" onChange={(e) => setMoving({ ...m, reason: e.target.value })} />
            </div>
            {mProblem ? <div className="text-xs text-destructive">{mProblem}</div> : mAfter ? (
              <div className="text-xs text-muted-foreground">移した後: {teamWord(m.from)} 残り {mAfter.from}・{teamWord(m.to)} 残り {mAfter.to}</div>
            ) : null}
            {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
            <DialogFooter>
              <Button variant="outline" onClick={closeDialog}>取消</Button>
              <Button disabled={Boolean(mProblem) || act.busy} onClick={() => sendMove(m)}>移す</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {s && sCheck ? (
        <Dialog open onOpenChange={(v) => { if (!v) closeDialog(); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>配分を設定</DialogTitle>
              <DialogDescription>
                {s.quota.label}・{s.quota.period}。配分できるのは {capacityOf(s.quota)} 枚（上限 {s.quota.limit}{s.quota.initial ? `・当初 ${s.quota.initial}` : ""}）。
                空のチームは配分なし（親チームの配分か未配分から使う）。
              </DialogDescription>
            </DialogHeader>
            <div className="quotaDraft flex max-h-[50vh] flex-col gap-1 overflow-auto text-sm">
              <div className="grid grid-cols-[1fr_5rem_4rem] gap-x-2 text-[11px] text-muted-foreground"><span>チーム</span><span className="text-right">配分</span><span className="text-right">使用</span></div>
              {s.quota.teams.map((t) => (
                <div key={t.team} className="grid grid-cols-[1fr_5rem_4rem] items-center gap-x-2">
                  <span className="overflow-hidden text-ellipsis whitespace-nowrap" style={{ paddingLeft: `${t.depth}rem` }}>{t.team}</span>
                  <Input className="h-7 text-right" inputMode="numeric" value={s.draft[t.team] ?? ""} aria-label={`${t.team}の配分`}
                    onChange={(e) => setSetting({ ...s, draft: { ...s.draft, [t.team]: e.target.value } })} />
                  <span className="text-right text-xs tabular-nums text-muted-foreground">{t.ownUsed + t.ownPending}</span>
                </div>
              ))}
            </div>
            <div className={cn("text-xs", sCheck.problem ? "text-destructive" : "text-muted-foreground")}>
              {sCheck.problem || `合計 ${sCheck.total} 枚・未配分 ${capacityOf(s.quota) - sCheck.total} 枚`}
            </div>
            <Input className="h-8" value={s.reason} placeholder="理由（年度の初めなど）" aria-label="配分の理由" onChange={(e) => setSetting({ ...s, reason: e.target.value })} />
            {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
            <DialogFooter>
              <Button variant="outline" onClick={closeDialog}>取消</Button>
              <Button disabled={Boolean(sCheck.problem) || !Object.keys(sCheck.changes).length || act.busy} onClick={() => sendSet(s)}>保存</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
