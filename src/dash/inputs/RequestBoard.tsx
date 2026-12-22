// 入力「撮像依頼の有効・無効」: まとめ役が、自分のチーム（下のチームも）の撮像依頼のカードを枠へドラッグして、承認・差し戻し・
// 却下・停止・再開する（tsudo 2026-12-19: 「２列２行あって、ドラフト、有効、下に無効が２列にまたがる」）。
// 上の段: 申請中（下に差し戻しの帯）・有効。下の段: 無効（再開できる停止だけ。却下は直近の一覧を見るだけ）。
// カードを押すとダッシュボードの選択に（撮像依頼の詳細・表・地図のパネルがその依頼に）。ほかのパネルの選択（scope）でカードを絞る。
// 決めるのは MIKAGE（mikage/input/request_board/move。承認制の決まりのまま）。ドラッグはマウス・ペン・タッチ（pointer）。
import { type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RefreshCwIcon, SearchIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { outside } from "../../core/look";
import { Bar, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { status } from "../../core/esri.js";
import { written } from "../input-api";
import * as st from "../state";
import { type Board, type BoardCard, type Lane, LANE_WORDS, cardShown, dayText, dropOf, movable } from "../request-board";
import { type InputProps, useAct } from "./common";

/** 無効の枠にはじめに出す枚数（「さらに表示」で足す）。 */
const OFF_STEP = 30;
/** ドラッグと見る動きの大きさ（px）。 */
const DRAG_PX = 6;

const keyOf = (c: { store: string; id: string }) => `${c.store}\t${c.id}`;

interface Drag {
  cards: BoardCard[];
  x: number;
  y: number;
  over: Lane | null;
  word: string;
  ok: boolean;
}

/** 理由を聞いてから動かす（差し戻し・却下）。 */
interface Asking {
  to: Lane;
  action: string;
  cards: BoardCard[];
}

export function RequestBoardInput({ p, state, wall, scope, column, call }: InputProps) {
  const canMove = state.canMove === true && !wall;
  const [board, setBoard] = useState<Board | null>(null);
  const [team, setTeam] = useState("");
  const [find, setFind] = useState("");
  const [offShown, setOffShown] = useState(OFF_STEP);
  const [showRejected, setShowRejected] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [note, setNote] = useState("");
  const [localPick, setLocalPick] = useState<Set<string>>(new Set());
  const act = useAct();
  const root = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; card: BoardCard; id: number } | null>(null);
  const dragged = useRef(false);
  const asked = useRef(0);
  const seen = written.value.at;

  const load = () => void act.run(async () => {
    const n = ++asked.current;
    const v = await call<Board>("board");
    if (n === asked.current) setBoard(v);
  });
  useEffect(load, [seen]); // eslint-disable-line react-hooks/exhaustive-deps

  // ダッシュボードの選択（このパネルが選んだ依頼）。列がなければこの中だけで選ぶ
  const own = st.selections.value.find((x) => x.panel === p.id);
  const picked = column ? new Set((own && !own.not && own.dims.length === 1 && own.dims[0] === column ? own.tuples : []).map((t) => String(t[0]))) : localPick;
  const under = team ? board?.teams.find((t) => t.name === team)?.under ?? [team] : null;
  const filter = { under, scope: scope ?? null, find: "" };
  const lane = (k: Lane) => (board?.lanes[k] ?? []).filter((c) => cardShown(c, filter));
  const offAll = (board?.lanes.off ?? []).filter((c) => cardShown(c, { ...filter, find }));
  const rejected = (board?.rejected ?? []).filter((c) => cardShown(c, filter));
  const all = board ? (Object.keys(LANE_WORDS) as Lane[]).flatMap((k) => board.lanes[k]) : [];

  const choose = (c: BoardCard, add: boolean) => {
    if (column) st.selectKeys(p, column, [c.id], c.name, add);
    else {
      const next = new Set(add ? localPick : []);
      if (localPick.has(c.id) && (add || localPick.size === 1)) next.delete(c.id);
      else next.add(c.id);
      setLocalPick(next);
    }
  };

  // ---- ドラッグ ----
  const laneAt = (x: number, y: number): Lane | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-lane]");
    return el && root.current?.contains(el) ? (el.dataset.lane as Lane) : null;
  };
  const dragCards = (c: BoardCard) => {
    if (!picked.has(c.id)) return [c];
    const list = all.filter((x) => picked.has(x.id) && movable(x.status));
    return list.some((x) => keyOf(x) === keyOf(c)) ? list : [c];
  };
  const down = (e: ReactPointerEvent<HTMLElement>, c: BoardCard) => {
    dragged.current = false;
    if (!canMove || !movable(c.status) || e.button !== 0 || act.busy) return;
    start.current = { x: e.clientX, y: e.clientY, card: c, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveTo = (e: ReactPointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    if (!drag && Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_PX) return;
    const cards = drag?.cards ?? dragCards(s.card);
    dragged.current = true;
    const over = laneAt(e.clientX, e.clientY);
    const d = over ? dropOf(cards, over) : null;
    setDrag({ cards, x: e.clientX, y: e.clientY, over, word: d?.word ?? "", ok: Boolean(d?.moving.length) });
  };
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    start.current = null;
    const d = drag;
    setDrag(null);
    if (!d) return;
    const over = laneAt(e.clientX, e.clientY);
    if (!over) return;
    const drop = dropOf(d.cards, over);
    if (!drop.moving.length) {
      if (drop.refused.length) status(drop.refused.map((x) => `${x.card.name}: ${x.why}`).slice(0, 3).join("、"), "warn");
      return;
    }
    if (drop.reason) {
      setNote("");
      act.setError("");
      setAsking({ to: over, action: drop.reason, cards: drop.moving });
      return;
    }
    send(over, drop.moving, "");
  };
  const cancel = () => {
    start.current = null;
    setDrag(null);
  };

  const send = (to: Lane, cards: BoardCard[], reason: string) => void act.run(async () => {
    const said: string[] = [];
    let bad = false;
    let left = cards;
    for (const store of [...new Set(cards.map((c) => c.store))]) {
      const mine = cards.filter((c) => c.store === store);
      // 理由の窓は通ってから閉じる（通らなければ、打った理由を残して窓にわけを出す）
      if (left !== cards) setAsking((a) => (a ? { ...a, cards: left } : a));
      const v = await call<{ ok: boolean; text: string }>("move", {
        store, ids: mine.map((c) => c.id), to, note: reason, seen: Object.fromEntries(mine.map((c) => [c.id, c.updated])),
      });
      said.push(v.text);
      left = left.filter((c) => c.store !== store);
      bad ||= !v.ok;
    }
    setAsking(null);
    status(said.join("。"), bad ? "warn" : undefined);
    const v = await call<Board>("board");
    setBoard(v);
  });

  const closeAsking = () => {
    setAsking(null);
    act.setError("");
  };

  // ---- 見せ方 ----
  const cardProps = (c: BoardCard) => ({
    "data-request": c.id,
    "data-status": c.status,
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => down(e, c),
    onPointerMove: moveTo,
    onPointerUp: up,
    onPointerCancel: cancel,
    onClick: (e: ReactMouseEvent) => {
      if (dragged.current) {
        dragged.current = false;
        return;
      }
      choose(c, e.ctrlKey || e.metaKey || e.shiftKey);
    },
    title: canMove && movable(c.status) ? "ドラッグで枠へ・押すと選択（Ctrl で複数）" : "押すと選択（Ctrl で複数）",
    className: cn(
      "requestCard select-none rounded-md border bg-background px-2 py-1 text-left",
      canMove && movable(c.status) ? "cursor-grab touch-none" : "cursor-pointer",
      picked.has(c.id) && "border-primary bg-primary/5 ring-1 ring-inset ring-primary",
      drag?.cards.some((x) => keyOf(x) === keyOf(c)) && "opacity-40",
    ),
  });
  const zone = (k: Lane) => cn(
    drag && drag.over === k && (drag.ok ? "border-2 border-dashed border-primary bg-primary/10" : "border-2 border-dashed border-destructive/70 bg-destructive/5"),
  );
  const meta = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join("・");

  const head = (k: Lane, n: number, extra?: ReactNode, dot?: string) => (
    <div className="laneHead flex shrink-0 items-center gap-1.5 px-0.5 text-xs">
      <span className={cn("size-2 shrink-0 rounded-full", dot)} />
      <span className="font-medium">{LANE_WORDS[k]}</span>
      <span className="text-muted-foreground">{n} 件</span>
      {extra}
    </div>
  );

  if (!board) return act.error ? <Notice tone="bad">{act.error}</Notice> : <Spinner />;
  const draft = lane("draft");
  const returned = lane("returned");
  const active = lane("active");
  const off = offAll.slice(0, offShown);
  const none = !board.allowed ? "撮像依頼の有効・無効は撮像依頼・撮像計画の担当だけ（MIKAGE の担当）"
    : !board.groups.length ? "まとめ役のチームなし（このボードはまとめ役だけ）" : "";

  return (
    <div ref={root} className="requestBoard flex h-full min-h-[22rem] flex-col gap-1.5 text-sm">
      <Bar className="shrink-0">
        <span className="text-xs text-muted-foreground">チーム</span>
        <NativeSelect size="sm" value={team} aria-label="チーム" onChange={(e) => setTeam(e.target.value)}>
          <NativeSelectOption value="">すべて</NativeSelectOption>
          {board.teams.map((t) => <NativeSelectOption key={t.name} value={t.name}>{t.name}{t.under.length > 1 ? "（下のチームも）" : ""}</NativeSelectOption>)}
        </NativeSelect>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={load}><RefreshCwIcon /></Button>
        {act.busy ? <Spinner className="size-3" /> : null}
        {scope ? <Badge variant="outline" className="boardScope border-primary/40 bg-primary/5 font-normal text-primary" title="ほかのパネルの選択・地図の範囲で絞り込み中">ほかのパネルで絞り込み（{scope.size} 件中）</Badge> : null}
        {board.groups.length ? <Note className="ml-auto">まとめ役: {board.groups.join("・")}</Note> : null}
      </Bar>
      {board.notes.map((x) => <Notice key={x} tone="warn">{x}</Notice>)}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {none ? <Note className="py-1">{none}</Note> : (
        <div className="boardGrid grid min-h-0 flex-1 grid-cols-2 grid-rows-[minmax(0,3fr)_minmax(0,2fr)] gap-1.5">
          <section className={cn("boardLane flex min-h-0 flex-col gap-1 rounded-lg border bg-muted/40 p-1.5", zone("draft"))} data-lane="draft" aria-label="申請中">
            {head("draft", draft.length, <Note className="ml-auto text-[11px]">古い順</Note>, "bg-amber-500")}
            <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
              {draft.map((c) => (
                <button type="button" key={keyOf(c)} {...cardProps(c)}>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="font-medium">{c.name}</span>
                    <Badge variant="outline" className="font-normal">{c.group || "チームなし"}</Badge>
                    {c.overlaps ? <Badge variant="outline" className="border-orange-300 bg-orange-50 font-normal text-orange-700">重なり {c.overlaps}</Badge> : null}
                    {c.asked && c.asked !== "新規" ? <Badge variant="outline" className="border-orange-300 bg-orange-50 font-normal text-orange-700" title={c.asked}>{c.asked.split(":")[0]}</Badge> : null}
                  </div>
                  <div className="text-xs text-muted-foreground">{meta([c.period, c.priority && `優先度 ${c.priority}`, c.requester && `依頼者 ${c.requester}`])}</div>
                </button>
              ))}
              {!draft.length ? <Note className="px-1 text-xs">申請中の依頼なし</Note> : null}
            </div>
            <div className={cn("returnedStrip flex max-h-[40%] shrink-0 flex-col gap-1 rounded-md border border-dashed bg-background/60 p-1", zone("returned"))} data-lane="returned" aria-label="差し戻し">
              {head("returned", returned.length, <Note className="ml-auto text-[11px]">ここへ置くと差し戻し（理由）</Note>, "bg-orange-400")}
              <div className="flex min-h-0 flex-col gap-1 overflow-auto">
                {returned.map((c) => (
                  <button type="button" key={keyOf(c)} {...cardProps(c)}>
                    <div className="overflow-hidden text-ellipsis whitespace-nowrap text-xs">
                      <span className="font-medium">{c.name}</span>
                      <span className="text-muted-foreground">　{meta([c.group, c.reason ? `理由: ${c.reason}` : "申請者の出し直し待ち"])}</span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </section>
          <section className={cn("boardLane flex min-h-0 flex-col gap-1 rounded-lg border bg-muted/40 p-1.5", zone("active"))} data-lane="active" aria-label="有効">
            {head("active", active.length, <Note className="ml-auto text-[11px]">終わりが近い順</Note>, "bg-green-600")}
            <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
              {active.map((c) => (
                <button type="button" key={keyOf(c)} {...cardProps(c)}>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="font-medium">{c.name}</span>
                    <Badge variant="outline" className="font-normal">{c.group || "チームなし"}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {meta([c.end !== null ? `〜${dayText(c.end, true)}` : "終わりなし", c.priority && `優先度 ${c.priority}`, c.approvedBy && `承認 ${c.approvedBy} ${dayText(c.approvedAt)}`])}
                  </div>
                </button>
              ))}
              {!active.length ? <Note className="px-1 text-xs">有効な依頼なし</Note> : null}
            </div>
          </section>
          <section className={cn("boardLane col-span-2 flex min-h-0 flex-col gap-1 rounded-lg border bg-muted/60 p-1.5", zone("off"))} data-lane="off" aria-label="無効">
            {head("off", offAll.length, (
              <>
                <Note className="text-[11px]">停止（期間が残り、再開できるもの）</Note>
                <div className="ml-auto flex items-center gap-1">
                  <SearchIcon className="size-3 text-muted-foreground" />
                  <Input className="h-6 w-36 text-xs" value={find} placeholder="名前・依頼者" aria-label="無効の依頼を探す" onChange={(e) => { setFind(e.target.value); setOffShown(OFF_STEP); }} />
                  <Note className="text-[11px]">停止した順</Note>
                </div>
              </>
            ), "bg-zinc-400")}
            <div className="min-h-0 flex-1 overflow-auto">
              <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-1">
                {off.map((c) => (
                  <button type="button" key={keyOf(c)} {...cardProps(c)}>
                    <div className="overflow-hidden text-ellipsis whitespace-nowrap text-xs">
                      <span className="font-medium">{c.name}</span>
                      <span className="text-muted-foreground">　{meta([c.group, c.at ? dayText(c.at) : ""])}</span>
                    </div>
                  </button>
                ))}
              </div>
              {offAll.length > off.length ? (
                <Button size="xs" variant="ghost" className="mt-1" onClick={() => setOffShown(offShown + OFF_STEP)}>さらに表示（残り {offAll.length - off.length} 件）</Button>
              ) : null}
              {!offAll.length ? <Note className="px-1 text-xs">{find ? "当たる依頼なし" : "停止中の依頼なし"}</Note> : null}
              <div className="rejected mt-1">
                <Button size="xs" variant="ghost" className="text-muted-foreground" disabled={!rejected.length} onClick={() => setShowRejected(!showRejected)}>
                  却下 直近 {board.rejectedDays} 日 {rejected.length} 件（見るだけ）{rejected.length ? (showRejected ? " ▾" : " ▸") : ""}
                </Button>
                {showRejected && rejected.length ? (
                  <ul className="rejectedList flex flex-col gap-0.5 px-1 text-xs">
                    {rejected.map((x) => (
                      <li key={keyOf(x)} className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">
                        <span className="font-medium text-foreground">{x.name}</span>　{meta([x.group, x.by && `却下 ${x.by} ${dayText(x.at)}`, x.reason && `理由: ${x.reason}`])}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </div>
          </section>
        </div>
      )}
      {drag ? createPortal(
        <div className="boardGhost pointer-events-none fixed z-50 flex max-w-72 flex-col gap-0.5" style={{ left: drag.x + 12, top: drag.y + 8 }}>
          <div className="rotate-[-2deg] rounded-md border bg-background px-2.5 py-1.5 text-sm shadow-xl">
            <span className="font-medium">{drag.cards[0].name}</span>{drag.cards.length > 1 ? ` ほか ${drag.cards.length - 1} 件` : ""}
          </div>
          {drag.word ? <span className={cn("w-fit rounded px-1.5 py-0.5 text-[11px]", drag.ok ? "bg-primary text-primary-foreground" : "bg-destructive text-white")}>{drag.word}</span> : null}
        </div>,
        outside(),
      ) : null}
      {asking ? (
        <Dialog open onOpenChange={(v) => { if (!v) closeAsking(); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{asking.action}の理由</DialogTitle>
              <DialogDescription>
                {asking.cards.length === 1 ? `「${asking.cards[0].name}」` : `${asking.cards.length} 件`}を{asking.action}。
                {asking.action === "却下" ? "却下は元に戻せない（申請者は新しく依頼）。" : "申請者が直して出し直すと申請中へ戻る。"}
              </DialogDescription>
            </DialogHeader>
            <Textarea className="min-h-16 text-sm" value={note} autoFocus placeholder="理由（申請者に届く）" aria-label={`${asking.action}の理由`} onChange={(e) => setNote(e.target.value)} />
            {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
            <DialogFooter>
              <Button variant="outline" onClick={closeAsking}>やめる</Button>
              <Button variant={asking.action === "却下" ? "destructive" : "default"} disabled={!note.trim() || act.busy}
                onClick={() => send(asking.to, asking.cards, note.trim())}>{asking.action}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
