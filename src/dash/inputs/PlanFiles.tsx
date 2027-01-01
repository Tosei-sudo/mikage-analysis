// 入力「撮像計画ファイル出力」: 対象日の撮像計画を計算し（MIKAGE のドックの「計算」と同じ: 雲量・パス・枠・年間上限）、採用・見送りと
// 順番をカードのドラッグで決めて、確認のうえシステムのファイルを書き出す（出力履歴・撮像の範囲・繰り上げも。tsudo 2026-12-19:
// 「ファイル出力コマンドまでできたらいいな」）。採用の中で上下 = 順番、見送りとのあいだ = 手動で採用・見送り（枠を超えても採用）。
// 計算・詰め直し・書き出しは MIKAGE（mikage/input/plan_files/…）。カードを押すとダッシュボードの選択に。ほかのパネルの選択でカードを絞る。
// MIKAGE の設定ファイルに Web ツール「日次の計算」（dailyService の use: server）があれば、計算と詰め直しはこのページが材料を読んで
// ツールに頼む（plan-daily.ts）。計算のあとの「最適化」・「止める」・「最適化前の案に戻す」は、ドックと同じくボタン 1 つが段階で変わる。
// 書き出しは MIKAGE に、手の変更と見ていた計画の印を添えて頼む（MIKAGE が読み直して計算し、同じ計画の
// ときだけ書く）。ツールを直接呼べないときは MIKAGE に計算を頼む。
import { type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalculatorIcon, FolderOpenIcon, RotateCcwIcon, SquareIcon, WandSparklesIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { outside } from "../../core/look";
import { Bar, Check, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../../core/esri";
import { usePointerDrag } from "../../ui/pointer-drag";
import * as st from "../state";
import {
  type PlanCard, type PlanChange, type PlanDrop, type PlanImprove, type PlanLane, type PlanState, type PlanView, type Prepared, type Written,
  IMPROVED, PLAN_LANE_WORDS, TAKEN, cardLine, dayAfter, dayChoices, dropOf, isImproved, lanes, movable, reasonTag, stageOf, teamsOf,
} from "../plan-files";
import { type InputProps, useAct } from "./common";
import { DailyTool, ToolStopped, ToolUnavailable, dailyServiceOf } from "../../daily/service";
import { Stopped } from "../../daily/recorder";
import { did } from "../../core/web-log";
import { DailyPanel } from "../plan-daily";

/** ドラッグと見る動きの大きさ（px）。 */
const DRAG_PX = 6;

interface Drag {
  card: PlanCard;
  x: number;
  y: number;
  over: PlanLane | null;
  before: string | null;
  drop: PlanDrop | null;
}

/** 段階で変わるボタン（計算 → 最適化 → 止める → 最適化済み・最適化し直す。QGIS のドックと同じ）と、横の「計算し直す」「最適化前の案に戻す」。 */
function StepButtons(o: {
  stage: string; improved: boolean; improving: boolean; halted: boolean; busy: boolean; day: string; onTool: boolean;
  run: () => void; improve: () => void; stop: () => void; back: () => void;
}) {
  if (o.improving) {
    return (
      <>
        <Button size="sm" variant="outline" className="planStop" disabled={o.halted} onClick={o.stop}><SquareIcon />止める</Button>
        <span className="planImproving text-xs text-muted-foreground">{o.onTool ? "最適化中（「止める」で中止。案は変更なし）" : "最適化中（「止める」でその時点の案を使う）"}</span>
      </>
    );
  }
  if (!o.stage) return <Button size="sm" variant="outline" className="planRun" disabled={o.busy || !o.day} onClick={o.run}><CalculatorIcon />計算</Button>;
  const done = o.stage === IMPROVED;
  return (
    <>
      <Button
        size="sm" variant="outline" className="planImprove" disabled={o.busy || done} onClick={o.improve}
        title={done ? "この案は最適化済み。手動で採用・見送り・繰り上げを変えると、もう一度最適化できる" : "計算した案から撮像をいくつか外して置き直し、優先度の高い依頼がより多く入る案を探す（書き出しは最適化しなくても可能）"}
      >
        <WandSparklesIcon />{o.stage}
      </Button>
      <Button size="sm" variant="ghost" className="planAgain" disabled={o.busy} onClick={o.run} title="同じ日の依頼と雲量予報を読み直して、最初から計算（最適化と手動の変更は消える）">計算し直す</Button>
      {o.improved ? <Button size="sm" variant="ghost" className="planBack" disabled={o.busy} onClick={o.back} title="「計算」の案に戻す（手動の採用・見送り・繰り上げは残る）">最適化前の案に戻す</Button> : null}
    </>
  );
}

/** 計算の案との差の 1 行（依頼の名前は吹き出し）。 */
const ImprovedLine = ({ improve }: { improve?: PlanImprove }) =>
  (improve?.text ? <Note className="planImproved shrink-0" title={improve.names || undefined}>{improve.text}</Note> : null);

export function PlanFilesInput({ p, state, wall, scope, column, call }: InputProps) {
  const s = state as PlanState & typeof state;
  const systems = s.systems ?? [];
  const stores = s.stores ?? [];
  const canWrite = s.canWrite === true;
  const canMove = canWrite && !wall;
  const [day, setDay] = useState(s.tomorrow ?? "");
  const [system, setSystem] = useState(systems.length === 1 ? systems[0].system : "");
  const [store, setStore] = useState(stores[0] ?? "");
  const [team, setTeam] = useState("");
  const [view, setView] = useState<PlanView | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [confirm, setConfirm] = useState<Prepared | null>(null);
  const [result, setResult] = useState<Written | null>(null);
  const [localPick, setLocalPick] = useState<Set<string>>(new Set());
  const act = useAct();
  const session = useRef(`${p.id}-${Math.random().toString(36).slice(2, 10)}`);
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; card: PlanCard } | null>(null);
  const dragged = useRef(false);
  const days = useMemo(() => dayChoices(s.today ?? "", s.tomorrow ?? "", 7, day), [s.today, s.tomorrow, day]);
  // 日付が変わったら（様子の読み直し）、対象日も新しい明日に
  const tomorrow = useRef(s.tomorrow ?? "");
  useEffect(() => {
    setDay(dayAfter(day, tomorrow.current, s.today ?? "", s.tomorrow ?? "", view !== null));
    tomorrow.current = s.tomorrow ?? "";
  }, [s.today, s.tomorrow]); // eslint-disable-line react-hooks/exhaustive-deps
  const dailyKey = JSON.stringify(s.daily ?? null);
  const daily = useMemo(() => dailyServiceOf(JSON.parse(dailyKey)), [dailyKey]);
  // Web ツールで計算した計画（このページの材料）。onTool: 今の計画がそれ（false は MIKAGE の計画）
  const panel = useRef<DailyPanel | null>(null);
  const [onTool, setOnTool] = useState(false);
  const [step, setStep] = useState("");
  const [note, setNote] = useState("");
  const [changed, setChanged] = useState("");
  const [misses, setMisses] = useState<string[]>([]);
  const gone = useRef(false);
  // 最適化の途中（止める を押したか）
  const [improving, setImproving] = useState(false);
  const [halted, setHalted] = useState(false);
  const halt = useRef(false);
  useEffect(() => () => {
    gone.current = true;
    panel.current?.forget();
  }, []);

  // 選んだ依頼（このパネルの選択）。列がなければこの中だけで
  const own = st.selections.value.find((x) => x.panel === p.id);
  const picked = column ? new Set((own && !own.not && own.dims.length === 1 && own.dims[0] === column ? own.tuples : []).map((t) => String(t[0]))) : localPick;
  const cards = (view?.cards ?? []).filter((c) => !scope || scope.has(c.id));
  const lane = lanes(cards, team);
  const teams = teamsOf(view?.cards ?? []);
  const stage = stageOf(view, canMove);
  const improved = isImproved(view);
  const targetLabel = systems.find((x) => x.system === (view?.target ?? system))?.label ?? "";

  // ---- Web ツール・MIKAGE への頼み ----
  const cancelled = () => gone.current || halt.current;
  const toMikage = (why: string) => {
    panel.current?.forget();
    setOnTool(false);
    setMisses([]);
    setNote(why ? `Web ツールを直接呼び出せないため MIKAGE が計算（${why}）` : "");
  };
  /** ツールに届かないときの最適化: 途中で止められるように、それまでの変更と分けて MIKAGE に頼む。 */
  const improveHere = async (at: object, before: PlanChange[]) => {
    setView(await call<PlanView>("run", { session: session.current, ...at, changes: before }));
    if (!halt.current) setView(await call<PlanView>("change", { session: session.current, op: "optimize" }));
  };
  const change = (body: PlanChange) => act.run(async () => {
    setResult(null);
    setChanged("");
    const pnl = panel.current;
    if (onTool && pnl) {
      try {
        const r = await pnl.change(body, cancelled);
        setView({ ...r.view, computed: { on: "server", why: "" } });
        setMisses(r.misses);
        return;
      } catch (e) {
        // ツールが断った変更は足さない（MIKAGE でも断られる）。届かないときは MIKAGE にそれまでの変更ごと頼む
        if (!(e instanceof ToolUnavailable)) throw halt.current ? new Error("最適化を中止（案は変更なし）") : e;
        const changes = [...pnl.changes, body];
        const at = { store: pnl.store, day: pnl.day, system: pnl.target };
        const before = pnl.changes;
        toMikage((e as Error).message);
        if (body.op === "optimize") return improveHere(at, before);
        setView(await call<PlanView>("run", { session: session.current, ...at, changes }));
        return;
      }
    }
    setView(await call<PlanView>("change", { session: session.current, ...body }));
  });
  const improve = () => {
    halt.current = false;
    setHalted(false);
    setImproving(true);
    void change({ op: "optimize" }).finally(() => {
      halt.current = false;
      setImproving(false);
    });
  };
  const stopImproving = () => {
    halt.current = true;
    setHalted(true);
    // MIKAGE で計算しているときは、その時点の案が返る（Web ツールはジョブを取り消し、案は変わらない）
    if (!onTool) void call("stop", { session: session.current }).catch(() => undefined);
  };
  const run = () => void act.run(async () => {
    setResult(null);
    setConfirm(null);
    setChanged("");
    if (daily?.use === "server") {
      if (panel.current?.tool.svc !== daily) {
        panel.current?.forget();
        panel.current = new DailyPanel(new DailyTool(daily));
      }
      const pnl = panel.current;
      try {
        const r = await pnl.start({ day, store, system, cancelled, step: setStep });
        setView({ ...r.view, computed: { on: "server", why: "" } });
        setMisses(r.misses);
        setOnTool(true);
        setNote("");
        return;
      } catch (e) {
        if (e instanceof ToolStopped || e instanceof Stopped) throw e;
        toMikage((e as Error).message);
      } finally {
        setStep("");
      }
    } else toMikage("");
    const sent = performance.now();
    setView(await call<PlanView>("run", { session: session.current, store, day, system }));
    did("web-daily", "この PC の MIKAGE", performance.now() - sent);
  });
  const chooseSystem = (v: string) => {
    setSystem(v);
    if (view) void change({ op: "system", system: v });
  };
  const chooseDay = (v: string) => {
    setDay(v);
    if (view && view.day !== v) {
      setView(null);
      setResult(null);
      toMikage("");
    }
  };
  const prepare = () => void act.run(async () => {
    setResult(null);
    setChanged("");
    const pnl = panel.current;
    if (onTool && pnl) {
      // 書くのは MIKAGE: 手の変更と見ていた計画の印を添えて頼む。MIKAGE が読み直して計算し、同じ計画のときだけ書く
      const seen = view?.stamp ?? "";
      const at = { store: pnl.store, day: pnl.day, system: pnl.target, changes: pnl.changes };
      toMikage("");
      setStep("MIKAGE が再読み込みして計算中");
      let again: PlanView;
      try {
        again = await call<PlanView>("run", { session: session.current, ...at, stamp: seen });
      } finally {
        setStep("");
      }
      setView(again);
      if (!again.same) {
        const skipped = again.skipped ?? [];
        setChanged([
          "データの変更により計画に変更あり（MIKAGE が再読み込みして計算した計画）。内容を確認してから、再度「書き出し」",
          ...(skipped.length ? [`適用できない手動の変更 ${skipped.length} 件をスキップ（${skipped.join("・")}）`] : []),
        ].join("\n"));
        return;
      }
    }
    const v = await call<Prepared>("prepare", { session: session.current });
    if (!v.ok) act.setError(v.text ?? "");
    else setConfirm(v);
  });
  const write = (replace: boolean) => {
    const c = confirm;
    setConfirm(null);
    if (!c?.token) return;
    void act.run(async () => {
      const v = await call<Written>("write", { session: session.current, token: c.token, replace });
      setResult(v);
      setView((x) => (x ? { ...x, folders: v.folders } : x));
      status(v.text.split("\n")[0], v.ok ? undefined : "warn");
    });
  };
  const open = (folder: string) => void act.run(async () => {
    const v = await call<{ message?: string }>("open", { session: session.current, folder });
    if (v.message) status(v.message);
  });

  const choose = (c: PlanCard, add: boolean) => {
    if (column) st.selectKeys(p, column, [c.id], c.name, add);
    else {
      const next = new Set(add ? localPick : []);
      if (localPick.has(c.id) && (add || localPick.size === 1)) next.delete(c.id);
      else next.add(c.id);
      setLocalPick(next);
    }
  };

  // ---- ドラッグ（マウス・ペン・タッチ） ----
  const at = (x: number, y: number, card: PlanCard): { over: PlanLane | null; before: string | null } => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-lane]");
    if (!el || !root.current?.contains(el)) return { over: null, before: null };
    const over = el.dataset.lane as PlanLane;
    if (over !== "taken") return { over, before: null };
    const items = [...el.querySelectorAll<HTMLElement>("[data-key]")].filter((x) => x.dataset.key !== card.key);
    const next = items.find((x) => {
      const r = x.getBoundingClientRect();
      return y < r.top + r.height / 2;
    });
    return { over, before: next?.dataset.key ?? null };
  };
  const down = (e: ReactPointerEvent<HTMLElement>, c: PlanCard) => {
    dragged.current = false;
    if (!canMove || !movable(c) || e.button !== 0 || act.busy) return;
    start.current = { x: e.clientX, y: e.clientY, card: c };
    e.currentTarget.setPointerCapture(e.pointerId);
    follow(e);
  };
  const moveTo = (e: PointerEvent) => {
    const s0 = start.current;
    if (!s0) return;
    if (!drag && Math.hypot(e.clientX - s0.x, e.clientY - s0.y) < DRAG_PX) return;
    dragged.current = true;
    const { over, before } = at(e.clientX, e.clientY, s0.card);
    setDrag({ card: s0.card, x: e.clientX, y: e.clientY, over, before, drop: over ? dropOf(s0.card, over, before, lane.taken, improved) : null });
  };
  const up = (e: PointerEvent) => {
    const s0 = start.current;
    if (!s0) return;
    start.current = null;
    const d = drag;
    setDrag(null);
    if (!d) return;
    const { over, before } = at(e.clientX, e.clientY, s0.card);
    const drop = over ? dropOf(s0.card, over, before, lane.taken, improved) : null;
    if (drop) void change({ op: drop.op, keys: drop.keys, ...(drop.before ? { before: drop.before } : {}), ...(drop.last ? { last: true } : {}) });
  };
  const cancel = () => {
    start.current = null;
    setDrag(null);
  };
  const follow = usePointerDrag({ move: moveTo, up, cancel });

  // 対象日・システムが変わったら確認を閉じる
  useEffect(() => setConfirm(null), [day, system]);

  // ---- 見せ方 ----
  const [orderWord, dragWord] = improved ? ["最適化した案では並べ替え不可", "採用・見送り"] : ["上から優先", "順番と採用・見送り"];
  const dragHint = `ドラッグで${dragWord}を変更。押すと選択（Ctrl で複数）`;
  const badge = (text: string, tone = "", title?: string) => (
    <Badge variant="outline" title={title} className={cn("font-normal", tone)}>{text}</Badge>
  );
  const amber = "border-amber-300 bg-amber-50 text-amber-700";
  const blue = "border-sky-300 bg-sky-50 text-sky-700";

  const cardView = (c: PlanCard, n: number | null) => {
    const taken = c.result === TAKEN;
    const tag = taken ? "" : reasonTag(c);
    const line = (
      <div className="flex flex-wrap items-center gap-1">
        {n !== null ? <span className="w-4 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{n}</span> : null}
        <span className="font-medium">{c.name}</span>
        {c.times ? badge(c.times) : null}
        {badge(c.group || "チームなし")}
        {taken && c.together ? badge(`まとめ ${c.together} 件`, blue, c.merged) : null}
        {c.member ? badge("同乗", blue, c.merged) : null}
        {c.boost && c.boost.offer ? badge(`繰り上げ +${c.boost.offer}`, amber, c.boost.reason) : null}
        {c.manual === TAKEN ? badge("手動で採用", blue) : null}
        {tag ? badge(tag, tag === "手動で見送り" ? "" : amber, c.reason) : null}
        {c.pinned ? badge(`書き出し済み（${c.pinned.split(" ")[0]}）`, "text-muted-foreground", "他のシステムで書き出し済み（変更不可）") : null}
        {c.carried ? badge("前日から") : null}
        {!view?.target && c.system && taken ? <span className="ml-auto text-[11px] text-muted-foreground">{c.system}</span> : null}
      </div>
    );
    return (
      <div
        key={c.key}
        data-key={c.key}
        data-request={c.id}
        data-result={c.result}
        role="button"
        tabIndex={0}
        title={[...c.notes, canMove && movable(c) ? dragHint : "押すと選択（Ctrl で複数）"].filter(Boolean).join("\n")}
        onPointerDown={(e) => down(e, c)}
        onClick={(e: ReactMouseEvent) => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          choose(c, e.ctrlKey || e.metaKey || e.shiftKey);
        }}
        className={cn(
          "planCard select-none rounded-md border bg-background px-2 py-1 text-left",
          canMove && movable(c) ? "cursor-grab touch-none" : "cursor-pointer",
          c.sub && "ml-4",
          picked.has(c.id) && "border-primary bg-primary/5 ring-1 ring-inset ring-primary",
          drag?.card.key === c.key && "opacity-40",
        )}
      >
        {line}
        <div className={cn("text-xs text-muted-foreground", n !== null && "pl-5")}>{cardLine(c)}</div>
        {c.warnings.length ? <div className={cn("text-[11px] text-amber-700", n !== null && "pl-5")}>{c.warnings.join("・")}</div> : null}
        {c.boost && c.boost.offer ? (
          <div className={cn("text-xs", n !== null && "pl-5")} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            <Check checked={c.boost.taken} disabled={!canMove || act.busy} label={`${c.name}を繰り上げ`} className="text-xs" onChange={(v) => void change({ op: "boost", keys: [c.key], on: v })}>繰り上げ</Check>
          </div>
        ) : null}
      </div>
    );
  };
  const insertLine = (before: string | null) => (drag && drag.over === "taken" && drag.drop && drag.before === before ? (
    <div key={`line-${before ?? "end"}`} className="planInsert relative h-0.5 shrink-0 rounded bg-primary">
      <span className="absolute -top-2 right-1 rounded bg-primary px-1.5 text-[10px] leading-4 text-primary-foreground">{drag.drop.word}</span>
    </div>
  ) : null);
  const zone = (k: PlanLane) => cn(drag && drag.over === k && (drag.drop ? "border-primary bg-primary/5" : "border-dashed"));

  if (!canWrite) return <Note className="p-1">撮像計画ファイル出力は撮像計画の担当のみ（MIKAGE の担当）</Note>;
  const writeWord = view?.target ? `${targetLabel || view.target} を書き出し` : "書き出し";
  const taken = lane.taken;
  const held = lane.held;

  return (
    <div ref={root} className="planFiles flex h-full min-h-[22rem] flex-col gap-1.5 text-sm">
      <Bar className="shrink-0 flex-wrap">
        <span className="text-xs text-muted-foreground">対象日</span>
        <NativeSelect size="sm" value={day} aria-label="対象日" disabled={act.busy} onChange={(e) => chooseDay(e.target.value)}>
          {days.map(([v, w]) => <NativeSelectOption key={v} value={v}>{w}</NativeSelectOption>)}
        </NativeSelect>
        {stores.length > 1 ? (
          <NativeSelect size="sm" value={store} aria-label="保存先" disabled={act.busy} onChange={(e) => { setStore(e.target.value); setView(null); toMikage(""); }}>
            {stores.map((x) => <NativeSelectOption key={x} value={x}>{x}</NativeSelectOption>)}
          </NativeSelect>
        ) : null}
        <span className="text-xs text-muted-foreground">システム</span>
        <NativeSelect size="sm" value={view ? view.target : system} aria-label="システム" disabled={act.busy} onChange={(e) => chooseSystem(e.target.value)}>
          <NativeSelectOption value="">すべて</NativeSelectOption>
          {systems.map((x) => <NativeSelectOption key={x.system} value={x.system}>{x.label}</NativeSelectOption>)}
        </NativeSelect>
        {teams.length > 1 ? (
          <>
            <span className="text-xs text-muted-foreground">チーム</span>
            <NativeSelect size="sm" value={team} aria-label="チーム" onChange={(e) => setTeam(e.target.value)}>
              <NativeSelectOption value="">すべて</NativeSelectOption>
              {teams.map((x) => <NativeSelectOption key={x} value={x}>{x}</NativeSelectOption>)}
            </NativeSelect>
          </>
        ) : null}
        <StepButtons stage={stage} improved={improved} improving={improving} halted={halted} busy={act.busy} day={day} onTool={onTool}
          run={run} improve={improve} stop={stopImproving} back={() => void change({ op: "unoptimize" })} />
        {act.busy ? <Spinner className="size-3" /> : null}
        {act.busy && step ? <span className="planStep text-xs text-muted-foreground">{step}</span> : null}
        {!act.busy && view && s.daily ? (
          <Badge variant="outline" className="planWhere font-normal text-muted-foreground" title={view.computed?.why || undefined}>
            {view.computed?.on === "server" ? "サーバーで計算" : "PC で計算"}
          </Badge>
        ) : null}
        {scope ? <Badge variant="outline" className="border-primary/40 bg-primary/5 font-normal text-primary" title="他のパネルの選択・地図の範囲で絞り込み中">他のパネルで絞り込み（{scope.size} 件中）</Badge> : null}
      </Bar>
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {changed ? <Notice tone="warn" className="planChanged">{changed}</Notice> : null}
      {note ? <Note className="planNote shrink-0">{note}</Note> : null}
      {misses.length ? (
        <Note className="planMisses shrink-0 text-amber-700" title={misses.join("\n")}>
          材料の不足 {misses.length} 件（読み込みに失敗した場合と同じ条件で計算。書き出しでは MIKAGE が再読み込み）
        </Note>
      ) : null}
      {!view ? (
        <Note className="py-2">対象日とシステムを選択して「計算」（MIKAGE の「撮像計画ファイル出力」と同じ計算: 雲量・パス・枠・年間上限）</Note>
      ) : (
        <>
          {view.quota.length ? (
            <div className={cn("planQuota shrink-0 rounded-md border px-2 py-1 text-xs", view.low ? amber : "bg-muted/40 text-muted-foreground")}>{view.quota.join("　・　")}</div>
          ) : null}
          {view.text ? <Note className="planText shrink-0 whitespace-pre-wrap">{view.text}</Note> : null}
          <ImprovedLine improve={view.improve} />
          <div className="planGrid grid min-h-0 flex-1 grid-cols-[3fr_2fr] gap-1.5">
            <section className={cn("planLane flex min-h-0 flex-col gap-1 rounded-lg border bg-muted/40 p-1.5", zone("taken"))} data-lane="taken" aria-label="採用">
              <div className="flex shrink-0 items-center gap-1.5 px-0.5 text-xs">
                <span className="size-2 rounded-full bg-green-600" />
                <span className="font-medium">{PLAN_LANE_WORDS.taken} {taken.length} 件</span>
                <Note className="text-[11px]">{orderWord}</Note>
                <Note className="ml-auto text-[11px]">{view.rooms.map((r) => r.text).filter(Boolean).join("　")}</Note>
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
                {taken.flatMap((c, i) => [insertLine(c.key), cardView(c, i + 1)])}
                {insertLine(null)}
                {!taken.length ? <Note className="px-1 text-xs">採用の依頼なし</Note> : null}
              </div>
            </section>
            <section className={cn("planLane flex min-h-0 flex-col gap-1 rounded-lg border bg-muted/60 p-1.5", zone("held"))} data-lane="held" aria-label="見送り">
              <div className="flex shrink-0 items-center gap-1.5 px-0.5 text-xs">
                <span className="size-2 rounded-full bg-zinc-400" />
                <span className="font-medium">{PLAN_LANE_WORDS.held} {held.length} 件</span>
                <Note className="ml-auto text-[11px]">採用に移動すると枠を超えても採用</Note>
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
                {held.map((c) => cardView(c, null))}
                {!held.length ? <Note className="px-1 text-xs">見送りの依頼なし</Note> : null}
              </div>
            </section>
          </div>
          {result ? (
            <div className="planResult shrink-0">
              <Notice tone={result.ok ? "info" : "warn"}>{result.text}</Notice>
            </div>
          ) : null}
          <Bar className="shrink-0">
            {view.folders.map((f) => (
              <Button key={f} size="xs" variant="ghost" className="planOpen max-w-80" title={f} disabled={act.busy || wall} onClick={() => open(f)}>
                <FolderOpenIcon /><span className="overflow-hidden text-ellipsis whitespace-nowrap">フォルダを開く（{f}）</span>
              </Button>
            ))}
            <div className="ml-auto flex items-center gap-1.5">
              <Button size="sm" variant="outline" className="planReset" disabled={!canMove || act.busy} onClick={() => void change({ op: "reset" })}><RotateCcwIcon />初期化</Button>
              <Button size="sm" className="planWrite" disabled={!canMove || act.busy || !view.counts.taken} onClick={prepare}>{writeWord}</Button>
            </div>
          </Bar>
        </>
      )}
      {drag ? createPortal(
        <div className="planGhost pointer-events-none fixed z-50 flex max-w-72 flex-col gap-0.5" style={{ left: drag.x + 12, top: drag.y + 8 }}>
          <div className="rotate-[-2deg] rounded-md border bg-background px-2.5 py-1.5 text-sm shadow-xl"><span className="font-medium">{drag.card.name}</span></div>
          {drag.drop && drag.over === "held" ? <span className="w-fit rounded bg-primary px-1.5 py-0.5 text-[11px] text-primary-foreground">{drag.drop.word}</span> : null}
        </div>,
        outside(),
      ) : null}
      {confirm ? (
        <Dialog open onOpenChange={(v) => { if (!v) setConfirm(null); }}>
          <DialogContent className="planConfirm sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>書き出し（{confirm.label || targetLabel || "すべてのシステム"}）</DialogTitle>
              <DialogDescription>{confirm.files} 件のファイルを書き出し、出力履歴を保存</DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1 text-sm">
              {(confirm.lines ?? []).map((x) => <div key={x} className="break-all">{x}</div>)}
              {confirm.earlierLine ? <div className="text-amber-700">{confirm.earlierLine}</div> : null}
            </div>
            <DialogFooter>
              {confirm.earlier ? (
                <>
                  <Button className="planReplace" onClick={() => write(true)}>置き換えて書き出し</Button>
                  <Button variant="outline" className="planAdd" onClick={() => write(false)}>追加して書き出し</Button>
                </>
              ) : <Button className="planGo" onClick={() => write(true)}>書き出し</Button>}
              <Button variant="outline" onClick={() => setConfirm(null)}>取消</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
