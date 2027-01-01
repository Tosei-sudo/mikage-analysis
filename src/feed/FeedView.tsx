// 新着画像の画面（MIKAGE から開いたときだけ。MIKAGE の「画像 ▸ 新着画像（ブラウザ）」・Ctrl+Alt+N で #feed）:
// 左に条件（保存・更新・絞り込み）、まん中にカード（古いものが上、いちばん下が新しい）、右に地図。
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { effect, useComputed } from "@preact/signals-react";
import { ArrowDownIcon, CheckIcon, EllipsisIcon, HistoryIcon, MapPinIcon, PencilIcon, RefreshCwIcon, XIcon } from "lucide-react";
import * as st from "./state";
import * as fm from "./feed-map";
import { thumbUrl } from "./api";
import {
  CHOSEN_KINDS, clock, conditionsText, daysAgo, doneText, historyByDay, intervalText, joinWhen, lineRating, nextAt, ratingOf, ratingTone, splitWhen,
  periodText, timeText, undone, type Area, type AreaChoices, type Card, type ChosenKind, type Conditions, type Period, type Review,
} from "./model";
import { status } from "../core/esri";
import { returned } from "../core/link";
import { zoneName } from "../core/zone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Bar, Check, FieldRow, Note, Notice, Section } from "@/components/app";
import { cn } from "@/lib/utils";

const fmt = (n: number) => n.toLocaleString("ja-JP");

/** 名前を付けて保存する小さな欄（保存した条件・描いた範囲）。 */
function NameForm({ value, onChange, label, submit, onSubmit, onCancel, note }: {
  value: string; onChange: (v: string) => void; label: string; submit: string; onSubmit: () => void; onCancel: () => void; note?: ReactNode;
}) {
  return (
    <form className="inlineForm mt-1.5 flex w-full min-w-0 flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <Input type="text" value={value} placeholder={label} aria-label={label} className="basis-full" onChange={(e) => onChange(e.target.value)} autoFocus />
      <Button type="submit" size="sm">{submit}</Button>
      <Button type="button" variant="outline" size="sm" onClick={onCancel}>取消</Button>
      {note ? <Note className="basis-full">{note}</Note> : null}
    </form>
  );
}

// ---- 左: 保存した条件 ------------------------------------------------------------------------------

function SavedBox() {
  const s = st.state.value!;
  const [mode, setMode] = useState<"" | "save" | "rename" | "delete">("");
  const [text, setText] = useState("");
  const toForm = useRef(false);
  const name = st.savedName.value;
  const close = () => { setMode(""); setText(""); };
  return (
    <Section title="保存した条件" className="feedBox">
      <div className="flex items-center gap-1.5">
        <NativeSelect aria-label="保存した条件" containerClassName="min-w-0 flex-1" value={name} onChange={(e) => st.chooseSaved(e.target.value)}>
          <NativeSelectOption value="">{s.saved.length ? "（未保存の条件）" : "（保存した条件なし）"}</NativeSelectOption>
          {s.saved.map((x) => <NativeSelectOption key={x.name} value={x.name} title={conditionsText(x.conditions, s.catalogs, st.areaChoices.value.labels)}>{x.name}</NativeSelectOption>)}
        </NativeSelect>
        <Button variant="outline" onClick={() => { setMode("save"); setText(name); }} title="左の条件と更新の間隔に名前を付けて保存">保存…</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="保存した条件の操作" disabled={!name}><EllipsisIcon /></Button>
          </DropdownMenuTrigger>
          {/* 選んだらその下の入力に移る（メニューのボタンに戻さない） */}
          <DropdownMenuContent align="end" onCloseAutoFocus={(e) => { if (toForm.current) { e.preventDefault(); toForm.current = false; } }}>
            <DropdownMenuItem onSelect={() => { toForm.current = true; setMode("rename"); setText(name); }}>名前の変更…</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => { toForm.current = true; setMode("delete"); }}>削除…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {mode === "save" || mode === "rename" ? (
        <NameForm value={text} onChange={setText} label="条件の名前" submit={mode === "save" ? "保存" : "変更"} onCancel={close}
          onSubmit={async () => { if (mode === "save" ? finished() && await st.save(text) : await st.rename(name, text)) close(); }}
          note={mode === "save" && s.saved.some((x) => x.name === text.trim()) ? "同じ名前の条件を上書き" : null} />
      ) : null}
      {mode === "delete" ? (
        <div className="inlineForm mt-1.5 flex flex-wrap items-center gap-1.5">
          <span>「{name}」を削除</span>
          <Button variant="destructive" size="sm" className="danger" autoFocus onClick={async () => { await st.remove(name); close(); }}>削除</Button>
          <Button variant="outline" size="sm" onClick={close}>取消</Button>
        </div>
      ) : null}
    </Section>
  );
}

// ---- 左: 検索条件 ------------------------------------------------------------------------------------

/**
 * 期間の端: 日付はブラウザのカレンダー（打っても可）、時刻は空なら終日（始めは 0:00 から、終わりはその日の終わりまで）。
 * tsudo 2026-12-18「Webだから、カレンダーインプットしたいな」「でも時間まで入力できるようにね」。
 */
function WhenEdit({ label, short, value, onChange }: { label: string; short: string; value: string; onChange: (v: string) => void }) {
  const { day, time } = splitWhen(value);
  // 日付より先に入れた時刻（日付が入ったら使う）
  const [early, setEarly] = useState("");
  const dayEl = useRef<HTMLInputElement>(null);
  const timeEl = useRef<HTMLInputElement>(null);
  return (
    <div className="whenBox">
      <div className="text-xs text-muted-foreground">{short}</div>
      <div className="when flex min-w-0 flex-wrap items-center gap-1">
        <Input ref={dayEl} type="date" max="9999-12-31" aria-label={`${label}の日付`} value={day} className="w-auto min-w-[7.75rem] flex-1 px-2 [color-scheme:light_dark]"
          onChange={(e) => onChange(joinWhen(e.target.value, time || early))} />
        <Input ref={timeEl} type="time" aria-label={`${label}の時刻`} value={day ? time : early} className="w-[5.75rem] px-2 [color-scheme:light_dark]" title="空なら終日"
          onChange={(e) => (day ? onChange(joinWhen(day, e.target.value)) : setEarly(e.target.value))} />
        {/* 打ちかけの欄も空にする（値が空のままだと React は欄を直さない） */}
        <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" aria-label={`${label}を消去`} title="消去"
          onClick={() => { if (dayEl.current) dayEl.current.value = ""; if (timeEl.current) timeEl.current.value = ""; setEarly(""); onChange(""); }}><XIcon /></Button>
      </div>
    </div>
  );
}

function PeriodEdit({ label, value, onChange, optional }: { label: string; value: Period; onChange: (p: Period) => void; optional: boolean }) {
  return (
    <>
      <FieldRow label={label}>
        <NativeSelect aria-label={`${label}の指定方法`} value={value.kind} onChange={(e) => {
          const k = e.target.value;
          // 直近 n 日から日時へは、始めに今の n 日前を入れておく（終わりは空: 最新まで）
          const days = value.kind === "days" && value.days > 0 ? value.days : 7;
          onChange(k === "days" ? { kind: "days", days: 7 } : k === "dates" ? { kind: "dates", from: daysAgo(days), to: "" } : { kind: "none" });
        }}>
          <NativeSelectOption value="days">直近</NativeSelectOption>
          <NativeSelectOption value="dates">日時</NativeSelectOption>
          {optional ? <NativeSelectOption value="none">指定なし</NativeSelectOption> : null}
        </NativeSelect>
        {value.kind === "days" ? (
          <span className="inline-flex items-center gap-1">
            <Input type="number" min="1" max="3650" step="1" className="w-16" aria-label={`${label}の日数`} value={value.days}
              onChange={(e) => onChange({ kind: "days", days: Number(e.target.value) })} />日
          </span>
        ) : null}
      </FieldRow>
      {value.kind === "dates" ? (
        <div role="group" aria-label={`${label}の範囲`} className="period flex flex-col gap-1 pb-1.5">
          <WhenEdit label={`${label}の開始`} short="開始" value={value.from} onChange={(v) => onChange({ ...value, from: v })} />
          <WhenEdit label={`${label}の終了`} short="終了" value={value.to} onChange={(v) => onChange({ ...value, to: v })} />
          <Note>時刻なしは終日・終了なしは最新まで（{zoneName.value === "utc" ? "UTC" : "日本時間"}）</Note>
        </div>
      ) : null}
    </>
  );
}

/** 日付・時刻の欄で打ちかけのもの（ブラウザは値を空にするので、欄に聞く）。 */
function unfinished(): string {
  const el = document.querySelector<HTMLInputElement>("#feedView .feedSide input[type=date]:invalid, #feedView .feedSide input[type=time]:invalid");
  return el?.getAttribute("aria-label") ?? "";
}

/** 打ちかけの欄がないか。あれば知らせる。 */
function finished(): boolean {
  const u = unfinished();
  if (u) status(`${u}が入力途中。最後まで入力か消去`, "warn");
  return !u;
}

/** 「この条件で表示」。 */
function showNow(): void {
  if (finished()) void st.showConditions(fm.viewBox());
}

const GEOMETRY = { polygon: "面", line: "線", point: "点" } as const;

interface ChoiceItem { id: string; name: string; label: string; title?: string }

/** 種類ごとの選べるもの（名前は条件に残す名前、label は一覧の見せ方）。 */
function choiceItems(kind: ChosenKind, ch: AreaChoices): ChoiceItem[] {
  switch (kind) {
    case "saved":
      return (ch.saved ?? []).map((a) => ({ id: a.id, name: a.name, label: a.name, title: `保存: ${a.saved || "-"}${a.parts > 1 ? `・${a.parts} か所` : ""}` }));
    case "region":
      return (ch.region ?? []).map((r) => ({ id: r.id, name: r.name, label: r.category ? `${r.name}（${r.category}）` : r.name }));
    case "interest":
      return (ch.interest ?? []).map((i) => ({ id: i.id, name: i.name, label: `${i.name}（${i.point ? "地点" : "地域"}）` }));
    case "list":
      return (ch.list ?? []).map((x) => ({ id: x.id, name: x.name, label: `${x.name}（${fmt(x.count)} 件）`, title: `公開: ${x.share}` }));
    case "layer":
      return (ch.layer ?? []).map((l) => ({
        id: l.id, name: l.name, label: `${l.name}（${GEOMETRY[l.geometry]}）`, title: l.selected ? `選択している地物 ${fmt(l.selected)} 件` : "選択している地物なし",
      }));
  }
}

/** 選べるものがないときの説明。 */
function emptyText(kind: ChosenKind, ch: AreaChoices): string {
  if (ch.pending.includes(kind)) return "MIKAGE から取得中…";
  const failure = ch.failures[kind];
  if (failure) return `取得に失敗: ${failure}`;
  return {
    saved: "保存した範囲なし（描いた範囲を「保存…」、または MIKAGE の画像カタログで保存）",
    region: `${ch.labels.region}なし（用途が「関心地域」か「両方」の地域）`,
    interest: `${ch.labels.interest}なし（MIKAGE の「${ch.labels.interest}」で作成）`,
    list: "管理番号リストなし（MIKAGE の「管理番号リスト」で作成）",
    layer: "QGIS に点・線・面のベクターレイヤーなし",
  }[kind];
}

const NOTES: Record<ChosenKind, string> = {
  saved: "MIKAGE の画像カタログと同じ保存した範囲（この PC）",
  region: "検索のたびに MIKAGE が地域の形を取得",
  interest: "地点はその点が写っている画像",
  list: "リストの地域を 1 つの範囲に統合（停止中・形のない管理番号は除外）",
  layer: "検索のたびに QGIS のレイヤーの現在の地物を使用（選択も反映）",
};

function DrawnSave({ rings }: { rings: number[][][] }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return <Button variant="outline" size="sm" onClick={() => { setText(`範囲 ${timeText(Date.now())}`); setOpen(true); }} title="描いた範囲に名前を付けて MIKAGE の「保存した範囲」に保存（画像カタログでも選択可能）">保存…</Button>;
  }
  return (
    <NameForm value={text} onChange={setText} label="範囲の名前" submit="保存" onCancel={() => setOpen(false)}
      onSubmit={async () => { if (await st.saveDrawnArea(text, rings)) setOpen(false); }}
      note={(st.areaChoices.value.saved ?? []).some((a) => a.name === text.trim()) ? "同じ名前の範囲を上書き" : null} />
  );
}

function AreaEdit({ value }: { value: Area }) {
  const ch = st.areaChoices.value;
  const drawing = st.drawingArea.value;
  const setArea = (a: Area) => st.edit({ area: a });
  const chosen = CHOSEN_KINDS.includes(value.kind as ChosenKind) ? (value.kind as ChosenKind) : null;
  const items = chosen ? choiceItems(chosen, ch) : [];
  const chosenId = chosen ? (value as { id: string }).id : "";
  const choose = (kind: ChosenKind, id: string, more: Partial<{ selectedOnly: boolean }> = {}) => {
    const item = choiceItems(kind, ch).find((x) => x.id === id);
    const name = item?.name ?? (value as { name?: string }).name ?? "";
    setArea(kind === "layer"
      ? { kind, id, name, selectedOnly: more.selectedOnly ?? (value.kind === "layer" ? !!value.selectedOnly : false) }
      : { kind, id, name });
  };
  const offered = (kind: ChosenKind) => ch[kind] !== null || value.kind === kind;
  return (
    <FieldRow label="範囲">
      <NativeSelect aria-label="範囲" containerClassName="w-full" value={value.kind} onFocus={() => void st.loadAreas()} onChange={(e) => {
        const k = e.target.value;
        if (k === "map") setArea({ kind: "map" });
        else if (k === "drawn") setArea({ kind: "drawn", rings: value.kind === "drawn" ? value.rings : [] });
        else if ((CHOSEN_KINDS as string[]).includes(k)) choose(k as ChosenKind, choiceItems(k as ChosenKind, ch)[0]?.id ?? "");
        else setArea({ kind: "none" });
        if ((CHOSEN_KINDS as string[]).includes(k)) void st.loadAreas();
      }}>
        <NativeSelectOption value="map">右の地図の範囲</NativeSelectOption>
        <NativeSelectOption value="drawn">描いた範囲</NativeSelectOption>
        {CHOSEN_KINDS.filter(offered).map((k) => <NativeSelectOption key={k} value={k}>{k === "layer" ? "レイヤー（QGIS）" : ch.labels[k]}</NativeSelectOption>)}
        <NativeSelectOption value="none">指定なし（全域）</NativeSelectOption>
      </NativeSelect>
      {value.kind === "map" ? <Note>「この条件で表示」を押したときの地図の範囲（更新しても同じ範囲）</Note> : null}
      {value.kind === "drawn" ? (
        <div className="drawRow flex w-full min-w-0 flex-wrap items-center gap-1.5">
          <Button variant={drawing ? "secondary" : "outline"} size="sm" className={cn(drawing && "on border-primary text-primary")} onClick={() => {
            if (drawing) { fm.stopDraw(); st.drawingArea.value = false; return; }
            st.drawingArea.value = true;
            fm.startDraw((rings) => {
              st.drawingArea.value = false;
              if (rings) { setArea({ kind: "drawn", rings }); fm.setArea({ rings }); }
            });
          }}><PencilIcon />{drawing ? "描画を終了" : "範囲を描く"}</Button>
          {value.rings.length && ch.saved !== null && !drawing ? <DrawnSave rings={value.rings} /> : null}
          <Note className="basis-full">{drawing ? "右の地図でクリックで頂点、ダブルクリックで終了（Esc で取消）" : value.rings.length ? `描いた範囲（${fmt(value.rings[0].length - 1)} 点）` : "範囲なし"}</Note>
        </div>
      ) : null}
      {chosen ? (
        <div className="chosenRow flex w-full min-w-0 flex-wrap items-center gap-1.5">
          <NativeSelect aria-label={chosen === "layer" ? "レイヤー" : ch.labels[chosen]} containerClassName="w-full" value={chosenId} onFocus={() => void st.loadAreas()}
            onChange={(e) => choose(chosen, e.target.value)}>
            {!chosenId && !items.length ? <NativeSelectOption value="">（なし）</NativeSelectOption> : null}
            {chosenId && !items.some((x) => x.id === chosenId) ? <NativeSelectOption value={chosenId}>{(value as { name?: string }).name || chosenId}（一覧になし）</NativeSelectOption> : null}
            {items.map((x) => <NativeSelectOption key={x.id} value={x.id} title={x.title}>{x.label}</NativeSelectOption>)}
          </NativeSelect>
          {chosen === "layer" ? (
            <Check checked={value.kind === "layer" && !!value.selectedOnly} onChange={(v) => choose("layer", chosenId, { selectedOnly: v })}
              title="QGIS で選択中の地物のみ（検索のたびに現在の選択を使用）">選択した地物のみ</Check>
          ) : null}
          <Note className="basis-full">{items.length ? NOTES[chosen] : emptyText(chosen, ch)}</Note>
        </div>
      ) : null}
    </FieldRow>
  );
}

function SensorEdit({ value }: { value: string[] }) {
  const all = [...new Set([...st.sensors.value, ...value])];
  if (!all.length) return null;
  return (
    <Collapsible className="sensors">
      <FieldRow label="センサー">
        <CollapsibleTrigger className="group flex min-w-0 items-center gap-1 text-left text-sm hover:underline">
          <span className="overflow-hidden text-ellipsis whitespace-nowrap">{value.length ? value.join("、") : "すべて"}</span>
        </CollapsibleTrigger>
      </FieldRow>
      <CollapsibleContent className="sensorList flex max-h-40 flex-col gap-1 overflow-auto pt-1 pl-24">
        {all.map((n) => (
          <Check key={n} checked={value.includes(n)} onChange={(v) => st.edit({ sensors: v ? [...value, n] : value.filter((x) => x !== n) })}>{n}</Check>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

function ConditionsBox() {
  const s = st.state.value!;
  const c = st.form.value;
  const entry = s.catalogs.find((x) => x.label === c.catalog) ?? s.catalogs[0];
  const roles = entry?.roles ?? {};
  const num = (v: string): number | undefined => (v.trim() === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
  // 「条件をクリア」のあと、次に条件を変えるまでは、残る条件を出す
  const [cleared, setCleared] = useState<Conditions | null>(null);
  return (
    <Section title="検索条件" className="feedBox">
      <FieldRow label="カタログ">
        <NativeSelect aria-label="カタログ" containerClassName="w-full" value={c.catalog} onChange={(e) => { st.edit({ catalog: e.target.value, sensors: [] }); void st.loadSensors(e.target.value); }}>
          {s.catalogs.map((x) => <NativeSelectOption key={x.label} value={x.label}>{x.label}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <AreaEdit value={c.area} />
      {roles.acquired ? <PeriodEdit label={roles.acquired} value={c.acquired} optional onChange={(p) => st.edit({ acquired: p })} /> : null}
      {roles.registered ? <PeriodEdit label={roles.registered} value={c.registered} optional onChange={(p) => st.edit({ registered: p })} /> : null}
      {roles.sensor ? <SensorEdit value={c.sensors} /> : null}
      {roles.angle ? (
        <FieldRow label={roles.angle}>
          <Input type="number" min="0" max="90" step="1" className="w-16" aria-label={`${roles.angle}の上限`} value={c.maxAngle ?? ""}
            onChange={(e) => st.edit({ maxAngle: num(e.target.value) })} />° まで
        </FieldRow>
      ) : null}
      {roles.azimuth ? (
        <FieldRow label={roles.azimuth}>
          <Input type="number" min="0" max="360" className="w-16" aria-label={`${roles.azimuth}の開始`} value={c.azimuthFrom ?? ""} onChange={(e) => st.edit({ azimuthFrom: num(e.target.value) })} />
          〜
          <Input type="number" min="0" max="360" className="w-16" aria-label={`${roles.azimuth}の終了`} value={c.azimuthTo ?? ""} onChange={(e) => st.edit({ azimuthTo: num(e.target.value) })} />°
        </FieldRow>
      ) : null}
      {entry && entry.keyword.length ? (
        <FieldRow label="フリーワード">
          <Input type="search" aria-label="フリーワード" value={c.keyword} placeholder={entry.keyword.join("・") + " に部分一致"}
            onChange={(e) => st.edit({ keyword: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") showNow(); }} />
        </FieldRow>
      ) : null}
      <Bar className="mt-2">
        <Button onClick={showNow}>この条件で表示</Button>
        <Button variant="outline" onClick={() => setCleared(st.clearForm())}>条件をクリア</Button>
      </Bar>
      {cleared === c && st.shown.value !== c && roles.acquired ? <Note role="status" className="mt-1.5">残っている条件: {periodText(c.acquired, roles.acquired)}（すべての期間は「指定なし」）。「この条件で表示」で反映</Note> : null}
    </Section>
  );
}

// ---- 左: 更新・絞り込み --------------------------------------------------------------------------------

function UpdateBox() {
  const s = st.state.value!;
  const last = st.lastAt.value;
  const next = nextAt(last, st.interval.value);
  return (
    <Section title="更新" className="feedBox">
      <div className="flex items-center gap-1.5">
        <NativeSelect aria-label="更新の間隔" containerClassName="min-w-0 flex-1" value={String(st.interval.value)} onChange={(e) => st.setInterval_(Number(e.target.value))}>
          {s.intervals.map((m) => <NativeSelectOption key={m} value={String(m)}>{intervalText(m)}</NativeSelectOption>)}
        </NativeSelect>
        <Button variant="outline" disabled={st.busy.value || !st.shown.value} onClick={() => void st.search(false)}>
          <RefreshCwIcon className={cn(st.busy.value && "animate-spin")} />最新を取得
        </Button>
      </div>
      <Note className="mt-1" aria-live="polite">
        {st.busy.value ? "検索中…" : last ? `前回の更新 ${clock(last)}${next ? `・次回 ${clock(next)}` : "・自動更新は停止中"}` : !st.shown.value ? "「この条件で表示」の後に自動更新を開始" : ""}
      </Note>
      <Note>このページを開いている間のみ、同じ条件で再検索</Note>
    </Section>
  );
}

function FilterBox() {
  const s = st.state.value!;
  const f = st.filters.value;
  const cardSensors = [...new Set(st.cards.value.map((c) => c.sensor).filter(Boolean))].sort();
  return (
    <Section title="絞り込み" className="feedBox">
      {s.done ? (
        <Check checked={st.choices.value.undoneOnly} onChange={(v) => void st.setChoice("undoneOnly", v)} className="py-0.5"
          title="未判読の画像のみ（この画面で判読済みにした画像は、切り替えるまで表示）">未判読のみ</Check>
      ) : null}
      {s.observations ? (
        <FieldRow label="観測記録">
          <NativeSelect aria-label="観測記録で絞り込み" containerClassName="w-full" value={f.records} onChange={(e) => st.setFilters({ records: e.target.value as "all" | "none" | "some" })}>
            <NativeSelectOption value="all">すべて</NativeSelectOption>
            <NativeSelectOption value="none">なし</NativeSelectOption>
            <NativeSelectOption value="some">あり</NativeSelectOption>
          </NativeSelect>
        </FieldRow>
      ) : null}
      {cardSensors.length > 1 || f.sensor ? (
        <FieldRow label="センサー">
          <NativeSelect aria-label="センサーで絞り込み" containerClassName="w-full" value={f.sensor} onChange={(e) => st.setFilters({ sensor: e.target.value })}>
            <NativeSelectOption value="">すべて</NativeSelectOption>
            {[...new Set([...cardSensors, ...(f.sensor ? [f.sensor] : [])])].map((n) => <NativeSelectOption key={n} value={n}>{n}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      <FieldRow label="写っている地物">
        <Input type="search" aria-label="写っている地物の名前" placeholder="名前の一部" value={f.feature}
          onChange={(e) => { st.setFilters({ feature: e.target.value }); if (e.target.value.trim()) st.wantAll(); }} />
      </FieldRow>
    </Section>
  );
}

// ---- まん中: カード -----------------------------------------------------------------------------------

const THUMB = "thumb relative grid h-[200px] w-[270px] place-items-center overflow-hidden rounded-md bg-muted @max-[620px]:h-[148px] @max-[620px]:w-[200px]";

/** フットプリントの形（サムネイルがないとき・読めないとき）。 */
function Shape({ rings, note }: { rings: number[][][] | null; note?: string }) {
  if (!rings || !rings.length) return <div className={cn(THUMB, "empty text-xs text-muted-foreground")}>{note || "形なし"}</div>;
  const pts = rings.flat();
  const lat = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const k = Math.cos((lat * Math.PI) / 180) || 1;
  const xs = pts.map((p) => p[0] * k), ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const w = 270, h = 200, pad = 16;
  const sc = Math.min((w - 2 * pad) / (x1 - x0 || 1e-9), (h - 2 * pad) / (y1 - y0 || 1e-9));
  const ox = (w - (x1 - x0) * sc) / 2, oy = (h - (y1 - y0) * sc) / 2;
  const d = rings.map((r) => "M" + r.map((p) => `${(ox + (p[0] * k - x0) * sc).toFixed(1)},${(h - oy - (p[1] - y0) * sc).toFixed(1)}`).join("L") + "Z").join("");
  return (
    <div className={cn(THUMB, "shape")}>
      <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true" className="size-full"><path d={d} className="fill-primary/15 stroke-primary stroke-[1.5]" /></svg>
      {note ? <span className="absolute bottom-1 left-1.5 text-[11px] text-muted-foreground">{note}</span> : null}
    </div>
  );
}

function Thumb({ card }: { card: Card }) {
  const [failed, setFailed] = useState(false);
  // MIKAGE につなぎ直したら、読めなかったサムネイルをもう一度
  const back = returned.value;
  useEffect(() => setFailed(false), [back]);
  if (!card.thumb) return <Shape rings={card.footprint} />;
  if (failed) return <Shape rings={card.footprint} note="サムネイルは取得不可" />;
  return <div className={THUMB}><img src={thumbUrl(card.key)} alt={`${card.id} のサムネイル`} loading="lazy" width={270} height={200} className="block size-full object-contain" onError={() => setFailed(true)} /></div>;
}

function ColHead({ children }: { children: ReactNode }) {
  return <h4 className="mb-1 text-xs font-semibold text-muted-foreground">{children}</h4>;
}

function Files({ card }: { card: Card }) {
  const d = st.details.value.get(card.key);
  if (!card.files) return null;
  const off = st.unchecked.value.get(card.key);
  return (
    <div className="col files @max-[880px]:col-start-2 @max-[620px]:col-start-1">
      <ColHead>画像ファイル</ColHead>
      {!d ? <Note>確認中…</Note> : !d.files ? null : d.files.problem ? <div className="bad text-xs text-destructive">{d.files.problem}</div> : (
        <ul className="space-y-1 text-[13px]">
          {d.files.names.map((n, i) => (
            <li key={i}>
              <label title={n} className="flex cursor-pointer items-start gap-1.5 [overflow-wrap:anywhere]">
                <Checkbox className="mt-0.5" checked={!off?.has(i)} onCheckedChange={(v) => st.toggleFile(card.key, i, v === true)} />{n.split(/[\\/]/).pop()}
              </label>
            </li>
          ))}
          {d.files.more ? <li><Note>（他にもあり）</Note></li> : null}
        </ul>
      )}
    </div>
  );
}

/** 評価の色（MIKAGE の画像カタログの「評価」の列と同じ: 可は緑、一部は黄、不可は赤）。 */
const TONE = {
  good: "border-success/60 bg-success/10 text-success",
  part: "border-warning/60 bg-warning/10 text-warning",
  bad: "border-destructive/60 bg-destructive/10 text-destructive",
  "": "text-muted-foreground",
} as const;
/** 色つきの行の上の評価（白地に評価の色の文字）。 */
const PILL = {
  good: "border-success/60 text-success",
  part: "border-warning/60 text-warning",
  bad: "border-destructive/60 text-destructive",
  "": "text-muted-foreground",
} as const;

/** カードの頭の評価（画像カタログの「評価」の列と同じ文字。行ごとはポインターを置くと）。 */
export function ReviewBadge({ review }: { review: Review }) {
  return (
    <Badge variant="outline" className={cn("review font-normal", TONE[ratingTone(review.rating)])} title={["画像の評価", ...review.lines].join("\n")}>
      評価 {review.text}
    </Badge>
  );
}

function Features({ card }: { card: Card }) {
  const d = st.details.value.get(card.key);
  if (!card.details) return null;
  const col = "col features @max-[880px]:col-start-2 @max-[620px]:col-start-1";
  if (!d) return <div className={col}><Note>写っている地物を確認中…</Note></div>;
  return (
    <div className={col}>
      {d.sections.map((s, i) => (
        <div className="sect mb-1" key={i}>
          <ColHead>{s.heading}</ColHead>
          <ul className="text-[13px]">
            {s.lines.map((l, j) => {
              // 共有の関心地域の行: その地域の画像の評価（tsudo 2026-12-18「画像の評価ついたらそれも画面に反映したい」）
              const r = lineRating(l, card.review);
              return (
                <li key={j} data-area={l.key} className={cn("rounded-sm px-1 py-px [overflow-wrap:anywhere]", l.color && "colored my-px")} style={l.color ? { background: l.color, color: textOn(l.color) } : undefined}>
                  {l.text}
                  {r ? <span className={cn("rating ml-1.5 inline-block rounded-sm border bg-background px-1 text-[11px] leading-4 font-semibold", PILL[ratingTone(ratingOf(r))])} title="画像の評価">{r}</span> : null}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {!d.sections.length ? <Note>写っている地物なし</Note> : null}
    </div>
  );
}

/** 背景の色の上の文字（黒か白）。 */
function textOn(color: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  if (!m) return "inherit";
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111" : "#fff";
}

/** 一度出したカードの高さ（遠くなって中身を外している間の高さ）。 */
const heights = new Map<string, number>();
/** まだ出していないカードの高さの見込み。 */
const CARD_H = 264;

/** 遠いカードの中身: ページ内の検索（Ctrl+F）で見つかるように、文字だけ。 */
function CardText({ card }: { card: Card }) {
  const d = st.details.value.get(card.key);
  return (
    <div className="text-xs text-muted-foreground">
      <b className="id">{card.id}</b>
      <p className="[overflow-wrap:anywhere]">
        {[timeText(card.acquired, true), ...card.rows.map(([k, v]) => `${k} ${v}`), ...(d?.sections ?? []).flatMap((x) => [x.heading, ...x.lines.map((l) => l.text)])].join(" ")}
      </p>
    </div>
  );
}

/**
 * カード。中身（ボタン・サムネイル・表）は、画面の近くにあるものだけに持たせる（1,000 枚を全部作ったままだと、
 * 別の画面に切り替えても 200 MB 余りを持ち続ける。隠れている間はどのカードも中身を外す）。
 */
const CardView = memo(function CardView({ card, watch }: { card: Card; watch: (el: Element, near: (on: boolean) => void) => () => void }) {
  const el = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => watch(el.current!, setNear), [watch]);
  const on = useComputed(() => st.current.value === card.key).value;
  return (
    <article data-key={card.key} ref={el} onMouseEnter={() => { st.current.value = card.key; fm.highlight(card.key); }}
      style={near ? undefined : { height: heights.get(card.key) ?? CARD_H, overflow: "hidden" }}
      className={cn("card mb-2.5 scroll-m-2 rounded-lg border bg-card px-3 pt-2 pb-3 text-card-foreground shadow-xs", undone(card) && "undone border-l-4 border-l-primary", card.done !== null && "done", on && "current ring-2 ring-[#f47230]/40")}>
      {near ? <CardFull card={card} /> : <CardText card={card} />}
    </article>
  );
});

function CardFull({ card }: { card: Card }) {
  const s = st.state.value!;
  const entry = s.catalogs.find((x) => x.label === card.catalog);
  const withoutFiles = entry ? !entry.files : !card.files;
  const todo = undone(card);
  const marking = st.marking.value.has(card.key);
  return (
    <>
      <header className="mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {todo ? <span className="size-2 rounded-full bg-primary" title="未判読" aria-label="未判読" /> : null}
        <b className="id text-[15px] font-semibold break-all">{card.id}</b>
        <span className="when text-muted-foreground tabular-nums">{timeText(card.acquired, true)}</span>
        {card.review ? <ReviewBadge review={card.review} /> : null}
        {card.arrived !== null ? <Badge className="new bg-[#f47230] text-white">新着 {clock(card.arrived)}</Badge> : null}
        {card.records !== null ? (
          <Badge variant="outline" className={cn("recs font-normal text-muted-foreground", card.records && "some border-success text-success")}>
            {card.records ? `観測記録 ${fmt(card.records)} 件` : "観測記録なし"}
          </Badge>
        ) : null}
        <span className="ml-auto flex flex-wrap gap-1.5">
          {withoutFiles
            ? <Button size="sm" onClick={() => void st.command("record", card)} title="観測記録の画像一覧に追加（画像 ID・撮像日時・範囲はカタログから取得）">ファイルなしで記録</Button>
            : <Button size="sm" onClick={() => void st.command("open", card)} title="チェックした画像ファイルを MIKAGE（QGIS）で開いて、その画像へ移動">MIKAGE で開く</Button>}
          <Button variant="outline" size="sm" onClick={() => void st.command("map", card)} title="QGIS の地図をこの画像の範囲へ移動して点滅"><MapPinIcon />MIKAGE の地図に表示</Button>
          {card.markable && card.done === null ? (
            <Button variant="outline" size="sm" className="markDone" disabled={marking} onClick={() => void st.setDone([card.key], true)}
              title="この画像の判読の完了を記録（自分の進捗。どの PC でも共通。判読の履歴に記録）"><CheckIcon />判読済み</Button>
          ) : null}
          {card.markable && card.done !== null ? (
            <span className="doneMark inline-flex items-center gap-1">
              <Badge className="doneBadge bg-success text-white"><CheckIcon />判読済み{card.done ? ` ${doneText(card.done)}` : ""}</Badge>
              <Button variant="ghost" size="sm" className="undo h-7 px-2 text-muted-foreground" disabled={marking} onClick={() => void st.setDone([card.key], false)}
                title="判読済みを取消（判読の履歴からも削除）">取消</Button>
            </span>
          ) : null}
        </span>
      </header>
      <div className="body grid grid-cols-[270px_minmax(230px,1.2fr)_minmax(130px,0.7fr)_minmax(170px,1fr)] items-start gap-x-3.5 gap-y-2.5 @max-[880px]:grid-cols-[270px_minmax(0,1fr)] @max-[620px]:grid-cols-1">
        <Thumb card={card} />
        <div className="col attrs">
          <table className="w-full border-collapse text-[13px]">
            <tbody>
              {card.rows.map(([k, v], i) => (
                <tr key={i}><th className="w-px py-px pr-2.5 text-left align-top font-normal whitespace-nowrap text-muted-foreground">{k}</th><td className="py-px [overflow-wrap:anywhere]">{v}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <Files card={card} />
        <Features card={card} />
      </div>
    </>
  );
}

/** カードへ動かす。動く間に近くのカードの中身が入って高さが変わるので、止まったところでもう一度合わせる。 */
function toCard(el: HTMLElement, block: "start" | "end" | "nearest", smooth = false): void {
  el.scrollIntoView({ block, behavior: smooth ? "smooth" : "instant" });
  const again = () => requestAnimationFrame(() => el.scrollIntoView({ block, behavior: "instant" }));
  if (!smooth) { requestAnimationFrame(again); return; }
  const gone = new AbortController();
  el.closest(".cardScroll")?.addEventListener("scrollend", again, { once: true, signal: gone.signal });
  // 動かなかった（もう見えていた）ときに、あとで人が動かしたのを戻さない
  setTimeout(() => gone.abort(), 1500);
}

function CardList() {
  const list = useRef<HTMLDivElement>(null);
  const near = useRef<IntersectionObserver | null>(null);
  const seen = useRef<IntersectionObserver | null>(null);
  /** 中身を持たせるカード（一覧の上下 1200px まで）と、その高さ。 */
  const body = useRef<{ near: IntersectionObserver; size: ResizeObserver; tell: Map<Element, (on: boolean) => void> } | null>(null);
  const placed = useRef<string>("");
  const v = st.visible.value;
  const cardOf = (e: IntersectionObserverEntry) => st.cards.value.find((c) => c.key === (e.target as HTMLElement).dataset.key);
  if (!near.current && typeof IntersectionObserver !== "undefined") {
    // 近づいたら写っている地物を調べる（少し先まで）
    near.current = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const card = e.isIntersecting ? cardOf(e) : undefined;
        if (card?.details) st.want(card.key);
      }
    }, { root: null, rootMargin: "200px 0px" });
    // 新着を見たことにするのは、カードの半分（または 150px）以上が見えたときだけ
    seen.current = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting || e.intersectionRect.height < Math.min(150, e.boundingClientRect.height * 0.5)) continue;
        const card = cardOf(e);
        if (card && card.arrived !== null) st.sawArrival(card.key);
      }
    }, { root: null, threshold: [0, 0.25, 0.5, 0.75, 1] });
  }
  const watch = useCallback((el: Element, tell: (on: boolean) => void) => {
    if (!body.current) {
      const inside = new Set<Element>();
      const size = new ResizeObserver((entries) => {
        for (const { target } of entries) {
          const h = (target as HTMLElement).offsetHeight;
          if (heights.size > 5000) heights.clear();
          if (h && inside.has(target)) heights.set((target as HTMLElement).dataset.key!, h);
        }
      });
      const tells = new Map<Element, (on: boolean) => void>();
      const io = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (e.isIntersecting) inside.add(e.target); else inside.delete(e.target);
          tells.get(e.target)?.(e.isIntersecting);
        }
      }, { root: list.current, rootMargin: "1200px 0px" });
      body.current = { near: io, size, tell: tells };
    }
    const b = body.current;
    b.tell.set(el, tell);
    b.near.observe(el);
    b.size.observe(el);
    near.current?.observe(el);
    seen.current?.observe(el);
    return () => {
      b.tell.delete(el);
      b.near.unobserve(el);
      b.size.unobserve(el);
      near.current?.unobserve(el);
      seen.current?.unobserve(el);
    };
  }, []);
  useEffect(() => () => { near.current?.disconnect(); seen.current?.disconnect(); body.current?.near.disconnect(); body.current?.size.disconnect(); }, []);
  // 条件を変えて並べ直したら: いちばん古い未判読（なければいちばん下）を出す
  useEffect(() => {
    const at = st.lastAt.value;
    const first = st.shown.value;
    const mark = JSON.stringify(first);
    if (!at || !list.current || placed.current === mark) return;
    placed.current = mark;
    const target = v.cards.find(undone) ?? v.cards[v.cards.length - 1];
    const el = target && list.current.querySelector(`[data-key="${CSS.escape(target.key)}"]`);
    if (el) toCard(el as HTMLElement, v.cards.find(undone) ? "start" : "end");
  });
  const arrivals = st.unseenArrivals.value;
  return (
    <div className="cardScroll @container relative min-h-0 flex-1 overflow-auto pb-16" ref={list}>
      {v.cards.map((c) => <CardView key={c.key} card={c} watch={watch} />)}
      {!st.shown.value && !st.busy.value ? (
        <div className="emptyList notYet flex flex-col items-center gap-3 py-10 text-center text-muted-foreground">
          <span>検索前。左の条件を確認して「この条件で表示」</span>
          <Button onClick={showNow}>この条件で表示</Button>
        </div>
      ) : !v.cards.length && !st.busy.value ? (
        <div className="emptyList py-10 text-center text-muted-foreground">{st.cards.value.length ? "絞り込みに合う画像なし" : st.lastAt.value ? "条件に合う画像なし" : ""}</div>
      ) : null}
      {v.pending ? <Note className="px-1 py-2">写っている地物を確認中（残り {fmt(v.pending)} 件）</Note> : null}
      {arrivals.length ? (
        <Button className="newBelow sticky bottom-3 z-[5] mx-auto flex rounded-full px-4 shadow-lg" onClick={() => {
          const el = list.current?.querySelector(`[data-key="${CSS.escape(arrivals[0].key)}"]`);
          if (el) toCard(el as HTMLElement, "start", true);
        }}><ArrowDownIcon />新着 {fmt(arrivals.length)} 件</Button>
      ) : null}
    </div>
  );
}

/** 「表示中をすべて判読済み」（押すと確かめる欄）。 */
function DoneAll() {
  const [asking, setAsking] = useState(false);
  const keys = st.shownUndone();
  if (!asking) {
    return <Button variant="outline" size="sm" className="doneAll" disabled={!keys.length} onClick={() => setAsking(true)}
      title="絞り込みで表示中のカードのうち、未判読のものをすべて判読済みに"><CheckIcon />表示中をすべて判読済み</Button>;
  }
  return (
    <span className="doneAllAsk inline-flex flex-wrap items-center gap-1.5 rounded-md border border-primary/40 bg-primary/5 px-2 py-0.5">
      <span>表示中の未判読 {fmt(keys.length)} 件を判読済みに</span>
      <Button size="sm" autoFocus disabled={!keys.length} onClick={async () => { if (await st.setDone(keys, true)) setAsking(false); }}>判読済みに変更</Button>
      <Button variant="outline" size="sm" onClick={() => setAsking(false)}>取消</Button>
    </span>
  );
}

const HISTORY_DAYS = [1, 7, 30, 90, 366];

/** 判読の履歴（自分の判読済み、新しいものが先。日ごとの件数）。 */
function HistoryDialog({ onClose }: { onClose: () => void }) {
  const s = st.state.value!;
  const [days, setDays] = useState(s.historyDays || 30);
  useEffect(() => { void st.loadHistory(days); }, [days]);
  const h = st.history.value;
  const groups = h ? historyByDay(h.items) : [];
  const inCards = new Map(st.cards.value.map((c) => [c.id, c.key] as const));
  const goTo = (key: string) => {
    onClose();
    setTimeout(() => {
      const el = document.querySelector(`#feedView [data-key="${CSS.escape(key)}"]`) as HTMLElement | null;
      if (el) toCard(el, "start", true);
      st.current.value = key;
      fm.highlight(key);
    }, 50);
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="historyDialog max-h-[85vh] overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>判読の履歴</DialogTitle>
          <DialogDescription>自分が判読済みにした画像（どの PC でも共通）。取消したものは除外</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <NativeSelect aria-label="判読の履歴の期間" value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
            {HISTORY_DAYS.map((n) => <NativeSelectOption key={n} value={String(n)}>{`直近 ${n} 日`}</NativeSelectOption>)}
          </NativeSelect>
          <span className="total" aria-live="polite">{st.historyBusy.value ? "取得中…" : h ? `${fmt(h.items.length)} 件${h.cut ? "（件数が多いため、新しいものから一部のみ）" : ""}` : ""}</span>
        </div>
        {st.historyError.value ? <Notice tone="warn">{st.historyError.value}</Notice> : null}
        <div className="historyList -mx-1 min-h-0 overflow-auto px-1" style={{ maxHeight: "calc(85vh - 10rem)" }}>
          {h && !h.items.length && !st.historyBusy.value ? <Note className="py-4 text-center">この期間の判読済みなし</Note> : null}
          {groups.map((g) => (
            <section key={g.day} className="historyDay mb-2">
              <h4 className="sticky top-0 flex items-baseline gap-2 border-b bg-background py-1 text-[13px] font-semibold">{g.day}<span className="count font-normal text-muted-foreground">{fmt(g.items.length)} 件</span></h4>
              <table className="w-full table-fixed border-collapse text-[13px]">
                <colgroup><col className="w-16" /><col /><col className="w-[34%]" /><col className="w-36" /></colgroup>
                <tbody>
                  {g.items.map((x, i) => {
                    const key = inCards.get(x.imageId);
                    return (
                      <tr key={i} className="border-b border-border/50">
                        <td className="py-0.5 pr-3 whitespace-nowrap text-muted-foreground tabular-nums">{x.at ? clock(x.at) : ""}</td>
                        <td className="py-0.5 pr-3 [overflow-wrap:anywhere]">
                          {key ? <button type="button" className="text-left text-primary hover:underline" onClick={() => goTo(key)} title="一覧のカードへ">{x.imageId}</button> : x.imageId}
                        </td>
                        <td className="py-0.5 pr-3 text-muted-foreground [overflow-wrap:anywhere]">{[x.catalog, x.sensor].filter(Boolean).join("・")}</td>
                        <td className="py-0.5 text-right whitespace-nowrap text-muted-foreground tabular-nums" title="撮像日時">{timeText(x.imageTime)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 画像を開くときの地図の向き・投影法（MIKAGE の画像カタログのドックと同じ設定）。 */
function MapViewBox() {
  const v = st.mapView.value;
  if (!v) return null;
  const same = "MIKAGE の画像カタログと共通の設定（どちらで変更しても両方に反映。次に開く画像から適用）";
  return (
    <>
      <label className="mapWay flex items-center gap-1.5 whitespace-nowrap" title={`画像を開くとき、地図を回転してこの向きを上に表示\n${same}`}>
        向き
        <NativeSelect size="sm" value={v.orientation} onChange={(e) => void st.setMapView({ orientation: e.target.value })}>
          {v.orientations.map((o) => <NativeSelectOption key={o.id} value={o.id}>{o.label}</NativeSelectOption>)}
        </NativeSelect>
      </label>
      <Check checked={v.matchCrs} onChange={(on) => void st.setMapView({ matchCrs: on })} title={`画像を開くとき、地図の投影法をその画像の座標系に変更\n${same}`}>投影法を画像に合わせる</Check>
    </>
  );
}

function TopBar() {
  const cards = st.cards.value;
  const v = st.visible.value;
  const s = st.state.value!;
  const c = st.shown.value;
  const [historyOpen, setHistoryOpen] = useState(false);
  const filtered = v.cards.length !== cards.length;
  const text = c ? `${st.savedName.value ? `「${st.savedName.value}」 ` : ""}${conditionsText(c, s.catalogs, st.areaChoices.value.labels)}` : "";
  return (
    <div className="feedTop flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[13px]">
      <div className="counts flex min-w-0 grow basis-72 items-baseline gap-x-2.5 whitespace-nowrap">
        {c ? <span className="shrink-0"><b>{fmt(cards.length)} 件</b>{s.done ? `・未判読 ${fmt(st.undoneCount.value)} 件` : ""}{filtered ? `（絞り込み ${fmt(v.cards.length)} 件）` : ""}</span> : <span>検索前</span>}
        {c ? <span className="cond min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground" title={`表示中の条件: ${text}`}>{text}</span> : null}
      </div>
      <Check checked={st.choices.value.closePrevious} onChange={(v2) => void st.setChoice("closePrevious", v2)} title="「MIKAGE で開く」のたびに、この画面から開いた前の画像を閉じる">前の画像を閉じる</Check>
      <MapViewBox />
      <Check checked={st.choices.value.notify} onChange={(v2) => void st.setChoice("notify", v2)} title="新着をブラウザの通知で表示（このページを開いている間）">通知を受信</Check>
      {s.done && c ? <DoneAll /> : null}
      {s.done ? <Button variant="outline" size="sm" className="historyButton" onClick={() => setHistoryOpen(true)} title="自分が判読済みにした画像（日ごとの件数）"><HistoryIcon />判読の履歴</Button> : null}
      {historyOpen ? <HistoryDialog onClose={() => setHistoryOpen(false)} /> : null}
    </div>
  );
}

// ---- 全体 -----------------------------------------------------------------------------------------

let started = false;

export function FeedView() {
  const mapEl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    fm.mountFeedMap(mapEl.current!, (key) => {
      st.current.value = key;
      fm.highlight(key);
      const el = document.querySelector(`#feedView [data-key="${CSS.escape(key)}"]`) as HTMLElement | null;
      if (el) toCard(el, "nearest", true);
      el?.classList.add("animate-flash");
      setTimeout(() => el?.classList.remove("animate-flash"), 1200);
    });
    const stop = effect(() => {
      fm.setFootprints(st.visible.value.cards);
      fm.highlight(st.current.peek());
    });
    const title = effect(() => { void st.undoneCount.value; void st.active.value; st.updateTitle(); });
    if (!started) { started = true; void st.start(); }
    const front = () => { if (st.active.peek()) void st.loadMapView(); };
    window.addEventListener("focus", front);
    return () => { stop(); title(); window.removeEventListener("focus", front); };
  }, []);
  const s = st.state.value;
  const why = st.problem.value;
  return (
    <div className="feedLayout grid min-h-0 flex-1 grid-cols-[300px_minmax(0,1fr)_380px] max-[1300px]:grid-cols-[270px_minmax(0,1fr)_300px] max-[1000px]:grid-cols-[250px_minmax(0,1fr)]">
      <aside className="feedSide min-h-0 overflow-auto border-r bg-background pb-6 text-[13px]">
        {s && !why ? (
          <>
            <SavedBox />
            <ConditionsBox />
            <UpdateBox />
            <FilterBox />
          </>
        ) : null}
      </aside>
      <section className="feedMain flex min-h-0 min-w-0 flex-col gap-1.5 px-3 pt-2">
        {why ? <Notice tone="warn">{why}</Notice> : s ? (
          <>
            <TopBar />
            {st.error.value ? <Notice tone="warn">{st.error.value}</Notice> : null}
            {st.notes.value.map((n, i) => <Notice key={i}>{n}</Notice>)}
            <CardList />
          </>
        ) : <Note className="px-1 py-2">MIKAGE に問い合わせ中…</Note>}
      </section>
      <div className="feedMapBox flex min-h-0 flex-col border-l bg-background max-[1000px]:hidden">
        <div className="feedMap relative min-h-[200px] flex-1 bg-surface" ref={mapEl} />
        <Note className="mapNote flex flex-wrap items-center gap-1 px-2.5 pt-1 pb-1.5">
          <span className="inline-block w-5.5 border-t-2 border-dashed border-destructive" /> 検索の範囲
          <span className="ml-1.5 inline-block h-2.5 w-3.5 border-2 border-primary bg-primary/10" /> 画像の範囲（クリックでカードへ）
        </Note>
      </div>
    </div>
  );
}
