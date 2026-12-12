// 新着画像の画面（MIKAGE から開いたときだけ。MIKAGE の「画像 ▸ 新着画像（ブラウザ）」・Ctrl+Alt+N で #feed）:
// 左に条件（保存・更新・絞り込み）、まん中にカード（古いものが上、いちばん下が新しい）、右に地図。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { effect } from "@preact/signals-react";
import { ArrowDownIcon, EllipsisIcon, MapPinIcon, PencilIcon, RefreshCwIcon } from "lucide-react";
import * as st from "./state";
import * as fm from "./feed-map";
import { thumbUrl } from "./api";
import {
  CHOSEN_KINDS, clock, conditionsText, intervalText, nextAt, timeText, type Area, type AreaChoices, type Card, type ChosenKind, type Conditions,
  type Period,
} from "./model";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
          <NativeSelectOption value="">{s.saved.length ? "（保存していない条件）" : "（保存した条件なし）"}</NativeSelectOption>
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
          onSubmit={async () => { if (mode === "save" ? await st.save(text) : await st.rename(name, text)) close(); }}
          note={mode === "save" && s.saved.some((x) => x.name === text.trim()) ? "同じ名前の条件を置き換える" : null} />
      ) : null}
      {mode === "delete" ? (
        <div className="inlineForm mt-1.5 flex flex-wrap items-center gap-1.5">
          <span>「{name}」を削除する</span>
          <Button variant="destructive" size="sm" className="danger" autoFocus onClick={async () => { await st.remove(name); close(); }}>削除</Button>
          <Button variant="outline" size="sm" onClick={close}>取消</Button>
        </div>
      ) : null}
    </Section>
  );
}

// ---- 左: 検索条件 ------------------------------------------------------------------------------------

function PeriodEdit({ label, value, onChange, optional }: { label: string; value: Period; onChange: (p: Period) => void; optional: boolean }) {
  return (
    <FieldRow label={label}>
      <NativeSelect aria-label={`${label}の決め方`} value={value.kind} onChange={(e) => {
        const k = e.target.value;
        onChange(k === "days" ? { kind: "days", days: 7 } : k === "dates" ? { kind: "dates", from: "", to: "" } : { kind: "none" });
      }}>
        <NativeSelectOption value="days">直近</NativeSelectOption>
        <NativeSelectOption value="dates">日付</NativeSelectOption>
        {optional ? <NativeSelectOption value="none">指定なし</NativeSelectOption> : null}
      </NativeSelect>
      {value.kind === "days" ? (
        <span className="inline-flex items-center gap-1">
          <Input type="number" min="1" max="3650" step="1" className="w-16" aria-label={`${label}の日数`} value={value.days}
            onChange={(e) => onChange({ kind: "days", days: Number(e.target.value) })} />日
        </span>
      ) : null}
      {value.kind === "dates" ? (
        <span className="flex w-full items-center gap-1">
          <Input type="text" className="min-w-0 flex-1" aria-label={`${label}の始め`} placeholder="2026-12-01" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} />
          〜
          <Input type="text" className="min-w-0 flex-1" aria-label={`${label}の終わり`} placeholder="2026-12-12 18:00" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} />
        </span>
      ) : null}
    </FieldRow>
  );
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
  if (ch.pending.includes(kind)) return "MIKAGE が読んでいるところ…";
  const failure = ch.failures[kind];
  if (failure) return `取得に失敗: ${failure}`;
  return {
    saved: "保存した範囲なし（描いた範囲を「保存…」、または MIKAGE の画像カタログで保存）",
    region: `${ch.labels.region}なし（用途が「関心地域」か「両方」の地域）`,
    interest: `${ch.labels.interest}なし（MIKAGE の「${ch.labels.interest}」で作る）`,
    list: "管理番号リストなし（MIKAGE の「管理番号リスト」で作る）",
    layer: "QGIS に点・線・面のベクターレイヤーなし",
  }[kind];
}

const NOTES: Record<ChosenKind, string> = {
  saved: "MIKAGE の画像カタログと同じ保存した範囲（この PC）",
  region: "検索のたびに MIKAGE が地域の形を読む",
  interest: "地点はその点が写っている画像",
  list: "リストの地域をまとめて 1 つの範囲に（停止中・形なしの管理番号は入れない）",
  layer: "検索のたびに QGIS のレイヤーの今の地物で（選択も）",
};

function DrawnSave({ rings }: { rings: number[][][] }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (!open) {
    return <Button variant="outline" size="sm" onClick={() => { setText(`範囲 ${timeText(Date.now())}`); setOpen(true); }} title="描いた範囲に名前を付けて MIKAGE の「保存した範囲」に保存（画像カタログでも選べる）">保存…</Button>;
  }
  return (
    <NameForm value={text} onChange={setText} label="範囲の名前" submit="保存" onCancel={() => setOpen(false)}
      onSubmit={async () => { if (await st.saveDrawnArea(text, rings)) setOpen(false); }}
      note={(st.areaChoices.value.saved ?? []).some((a) => a.name === text.trim()) ? "同じ名前の範囲を置き換える" : null} />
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
          }}><PencilIcon />{drawing ? "描くのをやめる" : "地図に描く"}</Button>
          {value.rings.length && ch.saved !== null && !drawing ? <DrawnSave rings={value.rings} /> : null}
          <Note className="basis-full">{drawing ? "右の地図でクリックして頂点、ダブルクリックで終わり（Esc で取消）" : value.rings.length ? `描いた範囲（${fmt(value.rings[0].length - 1)} 点）` : "まだ描いていない"}</Note>
        </div>
      ) : null}
      {chosen ? (
        <div className="chosenRow flex w-full min-w-0 flex-wrap items-center gap-1.5">
          <NativeSelect aria-label={chosen === "layer" ? "レイヤー" : ch.labels[chosen]} containerClassName="w-full" value={chosenId} onFocus={() => void st.loadAreas()}
            onChange={(e) => choose(chosen, e.target.value)}>
            {!chosenId && !items.length ? <NativeSelectOption value="">（なし）</NativeSelectOption> : null}
            {chosenId && !items.some((x) => x.id === chosenId) ? <NativeSelectOption value={chosenId}>{(value as { name?: string }).name || chosenId}（ない）</NativeSelectOption> : null}
            {items.map((x) => <NativeSelectOption key={x.id} value={x.id} title={x.title}>{x.label}</NativeSelectOption>)}
          </NativeSelect>
          {chosen === "layer" ? (
            <Check checked={value.kind === "layer" && !!value.selectedOnly} onChange={(v) => choose("layer", chosenId, { selectedOnly: v })}
              title="QGIS でいま選択している地物だけ（検索のたびに今の選択で）">選択した地物だけ</Check>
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
          <Input type="number" min="0" max="360" className="w-16" aria-label={`${roles.azimuth}の始め`} value={c.azimuthFrom ?? ""} onChange={(e) => st.edit({ azimuthFrom: num(e.target.value) })} />
          〜
          <Input type="number" min="0" max="360" className="w-16" aria-label={`${roles.azimuth}の終わり`} value={c.azimuthTo ?? ""} onChange={(e) => st.edit({ azimuthTo: num(e.target.value) })} />°
        </FieldRow>
      ) : null}
      {entry && entry.keyword.length ? (
        <FieldRow label="フリーワード">
          <Input type="search" aria-label="フリーワード" value={c.keyword} placeholder={entry.keyword.join("・") + " に部分一致"}
            onChange={(e) => st.edit({ keyword: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") void st.showConditions(fm.viewBox()); }} />
        </FieldRow>
      ) : null}
      <Bar className="mt-2">
        <Button onClick={() => void st.showConditions(fm.viewBox())}>この条件で表示</Button>
        <Button variant="outline" onClick={() => st.edit({ ...clearOf(c) })}>条件を消去</Button>
      </Bar>
    </Section>
  );
}

function clearOf(c: Conditions): Conditions {
  return { catalog: c.catalog, area: { kind: "none" }, acquired: { kind: "days", days: 7 }, registered: { kind: "none" }, sensors: [], keyword: "" };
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
          <RefreshCwIcon className={cn(st.busy.value && "animate-spin")} />今すぐ更新
        </Button>
      </div>
      <Note className="mt-1" aria-live="polite">
        {st.busy.value ? "検索しています…" : last ? `前の更新 ${clock(last)}${next ? `・次 ${clock(next)}` : "・自動の更新は止めている"}` : ""}
      </Note>
      <Note>このページを開いている間だけ、同じ条件で検索し直す</Note>
    </Section>
  );
}

function FilterBox() {
  const s = st.state.value!;
  const f = st.filters.value;
  const cardSensors = [...new Set(st.cards.value.map((c) => c.sensor).filter(Boolean))].sort();
  return (
    <Section title="絞り込み" className="feedBox">
      <Check checked={st.choices.value.unreadOnly} onChange={(v) => void st.setChoice("unreadOnly", v)} className="py-0.5">未読のみ</Check>
      {s.observations ? (
        <FieldRow label="観測記録">
          <NativeSelect aria-label="観測記録で絞る" containerClassName="w-full" value={f.records} onChange={(e) => st.setFilters({ records: e.target.value as "all" | "none" | "some" })}>
            <NativeSelectOption value="all">すべて</NativeSelectOption>
            <NativeSelectOption value="none">まだない</NativeSelectOption>
            <NativeSelectOption value="some">ある</NativeSelectOption>
          </NativeSelect>
        </FieldRow>
      ) : null}
      {cardSensors.length > 1 || f.sensor ? (
        <FieldRow label="センサー">
          <NativeSelect aria-label="センサーで絞る" containerClassName="w-full" value={f.sensor} onChange={(e) => st.setFilters({ sensor: e.target.value })}>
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
  if (!card.thumb) return <Shape rings={card.footprint} />;
  if (failed) return <Shape rings={card.footprint} note="サムネイルを取得できず" />;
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
      {!d ? <Note>調べています…</Note> : !d.files ? null : d.files.problem ? <div className="bad text-xs text-destructive">{d.files.problem}</div> : (
        <ul className="space-y-1 text-[13px]">
          {d.files.names.map((n, i) => (
            <li key={i}>
              <label title={n} className="flex cursor-pointer items-start gap-1.5 [overflow-wrap:anywhere]">
                <Checkbox className="mt-0.5" checked={!off?.has(i)} onCheckedChange={(v) => st.toggleFile(card.key, i, v === true)} />{n.split(/[\\/]/).pop()}
              </label>
            </li>
          ))}
          {d.files.more ? <li><Note>（ほかにもある）</Note></li> : null}
        </ul>
      )}
    </div>
  );
}

function Features({ card }: { card: Card }) {
  const d = st.details.value.get(card.key);
  if (!card.details) return null;
  const col = "col features @max-[880px]:col-start-2 @max-[620px]:col-start-1";
  if (!d) return <div className={col}><Note>写っている地物を調べています…</Note></div>;
  return (
    <div className={col}>
      {d.sections.map((s, i) => (
        <div className="sect mb-1" key={i}>
          <ColHead>{s.heading}</ColHead>
          <ul className="text-[13px]">
            {s.lines.map((l, j) => (
              <li key={j} className={cn("rounded-sm px-1 py-px [overflow-wrap:anywhere]", l.color && "colored my-px")} style={l.color ? { background: l.color, color: textOn(l.color) } : undefined}>{l.text}</li>
            ))}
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

function CardView({ card, observe }: { card: Card; observe: (el: Element | null) => void }) {
  const s = st.state.value!;
  const entry = s.catalogs.find((x) => x.label === card.catalog);
  const withoutFiles = entry ? !entry.files : !card.files;
  const on = st.current.value === card.key;
  return (
    <article data-key={card.key} ref={observe} onMouseEnter={() => { st.current.value = card.key; fm.highlight(card.key); }}
      className={cn("card mb-2.5 scroll-m-2 rounded-lg border bg-card px-3 pt-2 pb-3 text-card-foreground shadow-xs", !card.read && "unread border-l-4 border-l-primary", on && "current ring-2 ring-[#f47230]/40")}>
      <header className="mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {card.read ? null : <span className="size-2 rounded-full bg-primary" title="未読" aria-label="未読" />}
        <b className="id text-[15px] font-semibold break-all">{card.id}</b>
        <span className="when text-muted-foreground tabular-nums">{timeText(card.acquired)}</span>
        {card.arrived !== null ? <Badge className="new bg-[#f47230] text-white">新着 {clock(card.arrived)}</Badge> : null}
        {card.records !== null ? (
          <Badge variant="outline" className={cn("recs font-normal text-muted-foreground", card.records && "some border-success text-success")}>
            {card.records ? `観測記録 ${fmt(card.records)} 件` : "観測記録なし"}
          </Badge>
        ) : null}
        <span className="ml-auto flex flex-wrap gap-1.5">
          {withoutFiles
            ? <Button size="sm" onClick={() => void st.command("record", card)} title="観測記録の画像一覧に入れる（画像 ID・撮像日時・範囲はカタログから）">ファイルなしで記録</Button>
            : <Button size="sm" onClick={() => void st.command("open", card)} title="チェックした画像ファイルを MIKAGE（QGIS）で開いて、その画像へ移動">MIKAGE で開く</Button>}
          <Button variant="outline" size="sm" onClick={() => void st.command("map", card)} title="QGIS の地図をこの画像の範囲へ移動して点滅"><MapPinIcon />MIKAGE の地図に表示</Button>
          <Button variant="outline" size="sm" disabled={card.read} onClick={() => void st.markRead([card.key])}>既読</Button>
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
    </article>
  );
}

function CardList() {
  const list = useRef<HTMLDivElement>(null);
  const near = useRef<IntersectionObserver | null>(null);
  const seen = useRef<IntersectionObserver | null>(null);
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
  useEffect(() => () => { near.current?.disconnect(); seen.current?.disconnect(); }, []);
  const observe = (el: Element | null) => { if (el) { near.current?.observe(el); seen.current?.observe(el); } };
  // 条件を変えて並べ直したら: いちばん古い未読（なければいちばん下）を出す
  useEffect(() => {
    const at = st.lastAt.value;
    const first = st.shown.value;
    const mark = JSON.stringify(first);
    if (!at || !list.current || placed.current === mark) return;
    placed.current = mark;
    const target = v.cards.find((c) => !c.read) ?? v.cards[v.cards.length - 1];
    const el = target && list.current.querySelector(`[data-key="${CSS.escape(target.key)}"]`);
    if (el) (el as HTMLElement).scrollIntoView({ block: v.cards.find((c) => !c.read) ? "start" : "end" });
  });
  const arrivals = st.unseenArrivals.value;
  return (
    <div className="cardScroll @container relative min-h-0 flex-1 overflow-auto pb-16" ref={list}>
      {v.cards.map((c) => <CardView key={c.key} card={c} observe={observe} />)}
      {!v.cards.length && !st.busy.value ? (
        <div className="emptyList py-10 text-center text-muted-foreground">{st.cards.value.length ? "絞り込みに合う画像なし" : st.lastAt.value ? "条件に合う画像なし" : ""}</div>
      ) : null}
      {v.pending ? <Note className="px-1 py-2">写っている地物を調べています（あと {fmt(v.pending)} 件）</Note> : null}
      {arrivals.length ? (
        <Button className="newBelow sticky bottom-3 z-[5] mx-auto flex rounded-full px-4 shadow-lg" onClick={() => {
          const el = list.current?.querySelector(`[data-key="${CSS.escape(arrivals[0].key)}"]`);
          (el as HTMLElement | null)?.scrollIntoView({ block: "start", behavior: "smooth" });
        }}><ArrowDownIcon />新着 {fmt(arrivals.length)} 件</Button>
      ) : null}
    </div>
  );
}

function TopBar() {
  const cards = st.cards.value;
  const v = st.visible.value;
  const s = st.state.value!;
  const c = st.shown.value;
  const filtered = v.cards.length !== cards.length;
  const text = c ? `${st.savedName.value ? `「${st.savedName.value}」 ` : ""}${conditionsText(c, s.catalogs, st.areaChoices.value.labels)}` : "";
  return (
    <div className="feedTop flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[13px]">
      <div className="counts flex min-w-0 flex-1 items-baseline gap-x-2.5 whitespace-nowrap">
        <span><b>{fmt(cards.length)} 件</b>・未読 {fmt(st.unread.value)} 件{filtered ? `（絞り込み ${fmt(v.cards.length)} 件）` : ""}</span>
        {c ? <span className="cond min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground" title={`カードを出している条件: ${text}`}>{text}</span> : null}
      </div>
      <Check checked={st.choices.value.closePrevious} onChange={(v2) => void st.setChoice("closePrevious", v2)} title="「MIKAGE で開く」のたびに、前にこの画面から開いた画像を閉じる">前の画像を閉じる</Check>
      <Check checked={st.choices.value.notify} onChange={(v2) => void st.setChoice("notify", v2)} title="新着があったらブラウザの通知で知らせる（このページを開いている間）">通知を受け取る</Check>
      <Button variant="outline" size="sm" disabled={!st.unread.value} onClick={() => void st.markAllRead()}>すべて既読</Button>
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
      el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      el?.classList.add("animate-flash");
      setTimeout(() => el?.classList.remove("animate-flash"), 1200);
    });
    const stop = effect(() => {
      fm.setFootprints(st.visible.value.cards);
      fm.highlight(st.current.peek());
    });
    const title = effect(() => { void st.unread.value; void st.active.value; st.updateTitle(); });
    if (!started) { started = true; void st.start(); }
    return () => { stop(); title(); };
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
        ) : <Note className="px-1 py-2">MIKAGE に聞いています…</Note>}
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
