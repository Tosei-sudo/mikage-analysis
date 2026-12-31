// 入力「イベント」: イベントを作る・直す・終了・再開（範囲は地図のパネルで描く）。ほかのパネルで選んだ画像（観測記録・撮像依頼・
// 建物の行でも）をイベントに入れる・外す。MIKAGE の「イベント」と同じ（書くのは MIKAGE: mikage/input/events/…。削除は MIKAGE で）。
import { useEffect, useRef, useState } from "react";
import { MinusIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../../core/esri";
import { msOfText, timeText } from "../../core/zone";
import * as dr from "../drawn";
import { written } from "../input-api";
import { type InputProps, useAct, useMended, when } from "./common";
import { ITEM_WORDS } from "./items";
import { ShapeField, useEditForm, useLinkItems } from "./Linked";
import { changesOf } from "./forms";

export interface Ev {
  id: string;
  name: string;
  kind: string;
  status: string;
  start: number | null;
  end: number | null;
  note: string;
  createdBy: string;
  rings?: [number, number][][] | null;
}

interface Form {
  id: string;
  name: string;
  kind: string;
  status: string;
  start: string;
  end: string;
  note: string;
  area: dr.Shape | null;
  /** 範囲を外した（直すとき: 空の範囲を送る）。 */
  cleared: boolean;
}

const OPEN = "対応中";
const CLOSED = "終了";
const blank = (kind: string): Form => ({ id: "", name: "", kind, status: OPEN, start: timeText(Date.now()), end: "", note: "", area: null, cleared: false });
const formOf = (e: Ev): Form => ({
  id: e.id, name: e.name, kind: e.kind, status: e.status, start: e.start === null ? "" : timeText(e.start), end: e.end === null ? "" : timeText(e.end),
  note: e.note, area: e.rings?.length ? { kind: "polygon", rings: dr.openRings(e.rings) } : null, cleared: false,
});

function msOf(text: string, what: string): number | null {
  if (!text.trim()) return null;
  const v = msOfText(text);
  if (v === null) throw new Error(`${what}の形式が不正（YYYY-MM-DD HH:MM）`);
  return v;
}

const valuesOf = (f: Form) => ({ name: f.name, kind: f.kind, status: f.status, start: msOf(f.start, "開始日時"), end: msOf(f.end, "終了日時"), note: f.note });

/** 期間の言葉（2026-12-19 09:00〜 / 〜2026-12-20 18:00）。 */
const period = (e: Ev): string => (e.start === null && e.end === null ? "" : `${when(e.start)}〜${when(e.end)}`);

export function EventsInput({ p, part, state, wall, targets, call }: InputProps) {
  const kinds = (Array.isArray(state.kinds) ? state.kinds : []) as string[];
  const hasArea = state.area === true;
  const owner = `events:${p.id}`;
  const linked = useLinkItems(p, part, targets);
  const items = linked.items();
  const word = linked.type ? ITEM_WORDS[linked.type] : "項目";
  const [events, setEvents] = useState<Ev[] | null>(null);
  const [closed, setClosed] = useState(0);
  const [inside, setInside] = useState<Record<string, number>>({});
  const { f, opened, set, open, send, rebase, leave } = useEditForm<Form>(owner, "イベント", () => blank(kinds[0] ?? ""));
  const [put, setPut] = useState(true);
  const act = useAct();
  useMended(act, f, dr.drawnOf(owner));
  const seen = written.value.at;
  const key = items.map((x) => `${x.type}:${x.id}`).join(",");
  // 前の頼みの答えがあとから来ても使わない
  const asked = useRef({ list: 0, inside: 0, one: 0 });
  const load = () => void act.run(async () => {
    const n = ++asked.current.list;
    const v = await call<{ events: Ev[]; closed: number }>("list");
    if (n !== asked.current.list) return;
    setEvents(v.events);
    setClosed(v.closed);
  });
  const loadInside = () => void act.run(async () => {
    const n = ++asked.current.inside;
    if (!items.length) {
      setInside({});
      return;
    }
    const v = await call<{ items: Record<string, string[]> }>("of", { items });
    if (n !== asked.current.inside) return;
    const count: Record<string, number> = {};
    for (const ids of Object.values(v.items)) for (const id of ids) count[id] = (count[id] ?? 0) + 1;
    setInside(count);
  });
  useEffect(load, [seen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(loadInside, [key, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = async (e: Ev) => {
    if (!(await leave())) return;
    await act.run(async () => {
      const n = ++asked.current.one;
      const v = await call<{ event: Ev; counts: Record<string, number> }>("get", { id: e.id });
      if (n === asked.current.one) open(formOf(v.event));
    });
  };
  const fresh = async () => {
    if (!(await leave())) return;
    asked.current.one += 1;
    open(blank(kinds[0] ?? ""));
  };
  const save = () => void act.save(async () => {
    if (!f.name.trim()) throw new Error("名前を入力");
    const drawn = dr.drawnOf(owner);
    const rings = drawn?.rings ? dr.closedRings(drawn) : f.cleared ? [] : f.id ? undefined : f.area ? dr.closedRings(f.area) : undefined;
    const event = { ...(f.id ? { id: f.id, ...changesOf(valuesOf(f), valuesOf(opened)) } : valuesOf(f)), ...(rings !== undefined ? { rings } : {}) };
    const saved = send();
    const v = await call<{ event: Ev; new: boolean; added: number; there: number }>("save", { event, items: put && !f.id && items.length ? items : [] });
    saved(formOf(v.event));
    status(`イベント「${v.event.name}」を${v.new ? "作成" : "更新"}${v.added || v.there ? `・${word} ${v.added} 件を追加${v.there ? `（${v.there} 件は追加済み）` : ""}` : ""}`);
  });
  const toggle = (e: Ev) => void act.run(async () => {
    const want = e.status === CLOSED ? OPEN : CLOSED;
    const v = await call<{ event: Ev }>("status", { id: e.id, status: want });
    rebase(formOf(v.event));
    status(`イベント「${e.name}」を${want === CLOSED ? "終了" : "再開"}`);
  });
  const putIn = (e: Ev, unlink = false) => void act.run(async () => {
    const v = await call<{ added?: number; there?: number; removed?: number }>("link", { events: [e.id], items, unlink });
    status(unlink ? `「${e.name}」から${word} ${v.removed ?? 0} 件を除外` : `「${e.name}」に${word} ${v.added ?? 0} 件を追加${v.there ? `（${v.there} 件は追加済み）` : ""}`);
  });
  const kindOptions = [...kinds, ...(f.kind && !kinds.includes(f.kind) ? [f.kind] : [])];
  return (
    <div className="eventsInput flex flex-col gap-1.5 text-sm">
      <Bar>
        <span className="text-xs font-medium">対応中のイベント</span>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={() => { load(); loadInside(); }}><RefreshCwIcon /></Button>
        {events ? <Note>{events.length} 件{closed ? `（終了 ${closed} 件は MIKAGE の「イベント」に表示）` : ""}</Note> : null}
        {items.length ? <Note className="ml-auto">選択中の{word} {items.length} 件</Note> : null}
      </Bar>
      {!events ? (act.busy ? <Spinner /> : null) : !events.length ? <Note>対応中のイベントなし</Note> : (
        <ul className="eventList flex max-h-48 flex-col overflow-auto rounded border">
          {events.map((e) => (
            <li key={e.id} data-event={e.id} className={cn("eventRow flex items-center gap-1.5 border-t px-1.5 py-0.5 first:border-t-0", f.id === e.id && "bg-muted/60")}>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => void edit(e)} title="押すと下の欄で編集">
                <div className="overflow-hidden text-ellipsis whitespace-nowrap font-medium">{e.name}</div>
                <div className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{[e.kind, period(e)].filter(Boolean).join("　")}</div>
              </button>
              {inside[e.id] ? <Badge variant="secondary" className="inside font-normal" title={`選択した${word}のうち ${inside[e.id]} 件を追加済み`}>{inside[e.id]} 件</Badge> : null}
              {!wall && items.length ? (
                <>
                  <Button size="xs" variant="outline" className="putIn" disabled={act.busy} onClick={() => putIn(e)} title={`選択した${word}をこのイベントに追加`}><PlusIcon />追加</Button>
                  {inside[e.id] ? <Button size="icon-xs" variant="ghost" aria-label="除外" title={`選択した${word}をこのイベントから除外`} disabled={act.busy} onClick={() => putIn(e, true)}><MinusIcon /></Button> : null}
                </>
              ) : null}
              {!wall ? <Button size="xs" variant="ghost" disabled={act.busy} onClick={() => toggle(e)}>終了</Button> : null}
            </li>
          ))}
        </ul>
      )}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {wall ? null : (
        <div className="eventForm flex flex-col rounded border px-2 py-1">
          <Bar className="pb-0.5">
            <span className="text-xs font-medium">{f.id ? "イベントを編集" : "新しいイベント"}</span>
            {f.id ? <Button size="xs" variant="ghost" className="ml-auto" onClick={() => void fresh()}><PlusIcon />新規</Button> : null}
          </Bar>
          <FieldRow label="名前" as="label"><Input className="h-7 flex-1" value={f.name} aria-label="イベントの名前" onChange={(e) => set({ name: e.target.value })} /></FieldRow>
          <FieldRow label="種別">
            <NativeSelect size="sm" value={f.kind} aria-label="種別" onChange={(e) => set({ kind: e.target.value })}>
              <NativeSelectOption value="">（なし）</NativeSelectOption>
              {kindOptions.map((k) => <NativeSelectOption key={k} value={k}>{k}</NativeSelectOption>)}
            </NativeSelect>
            <NativeSelect size="sm" value={f.status} aria-label="状態" onChange={(e) => set({ status: e.target.value })}>
              <NativeSelectOption value={OPEN}>{OPEN}</NativeSelectOption>
              <NativeSelectOption value={CLOSED}>{CLOSED}</NativeSelectOption>
            </NativeSelect>
          </FieldRow>
          <FieldRow label="期間">
            <Input className="h-7 w-36" value={f.start} placeholder="開始日時" aria-label="開始日時" onChange={(e) => set({ start: e.target.value })} />
            <span className="text-xs">〜</span>
            <Input className="h-7 w-36" value={f.end} placeholder="終了日時（なし）" aria-label="終了日時" onChange={(e) => set({ end: e.target.value })} />
          </FieldRow>
          <FieldRow label="メモ"><Input className="h-7 flex-1" value={f.note} aria-label="メモ" onChange={(e) => set({ note: e.target.value })} /></FieldRow>
          {hasArea ? (
            <FieldRow label="範囲">
              <ShapeField owner={owner} kind="polygon" label="イベントの範囲" shown={f.cleared ? null : f.area} word="範囲" empty="範囲なし"
                onClear={() => set({ cleared: true })} />
            </FieldRow>
          ) : null}
          <Bar className="pt-1">
            <Button size="sm" disabled={act.busy} onClick={save}>{f.id ? "更新" : "作成"}</Button>
            {!f.id && items.length ? <Check checked={put} onChange={setPut} className="text-xs">選択した{word}（{items.length} 件）を追加</Check> : null}
          </Bar>
          {f.status === CLOSED && !f.end.trim() ? <Note>状態が「終了」で終了日時が空欄の場合は、現在の日時を設定</Note> : null}
        </div>
      )}
    </div>
  );
}
