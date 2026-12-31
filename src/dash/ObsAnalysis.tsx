// MIKAGE の観測記録の分析のパネル: 活動の推移（平常との差）・個体のいつもと違う動き・2 時期の変化。どれも一覧と地図
// （パネルの中の小さな地図）で、押すとその記録を選ぶ（ほかのパネルが絞られる）。計算は obs-trend.ts・obs-unusual.ts・obs-change.ts。
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Answer } from "../ui/sql/state";
import { msAt, timeText } from "../core/zone";
import type { Panel } from "./model";
import { type ObsCols, agoText, bucketStart } from "./obs";
import { type TrendBy, type TrendUnit, TREND_BYS, TREND_UNITS, newChange, newTrend, newUnusual, CHANGE_SPANS, CHANGE_BACKS, type ChangeBack } from "./obs-more";
import { STEP_WORD, TONE_COLORS, type TrendRow, type TrendTone, gridWkt, pointOf, toneOf, trendItems, trendStep, trendsOf } from "./obs-trend";
import { circleWkt, kmText, unusualOf } from "./obs-unusual";
import { CHANGE_COLORS, CHANGE_KINDS, type ChangeKind, changesOf, periodsOf } from "./obs-change";
import { pickRows, placeOf, rangeNow, useObs } from "./ObsPanels";
import { MiniMap, type MiniLayer, miniSpec } from "./MiniMap";
import * as masters from "./masters";
import * as st from "./state";

type View = "list" | "map";

/** 上の欄の期間の終わり（その日の終わり。なければ null）。 */
function rangeEnd(range: [string, string] | undefined): number | null {
  const m = range?.[1] ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(range[1]) : null;
  return m ? msAt(Number(m[1]), Number(m[2]), Number(m[3]) + 1) - 1 : null;
}

/** 記録の行の位置（形状の点）。 */
const whereOf = (a: Answer, cols: ObsCols) => {
  const i = cols.shape ? a.columns.indexOf(cols.shape) : -1;
  return (row: number) => (i >= 0 ? pointOf(a.rows[row]?.[i]) : null);
};

function ViewToggle({ v, set }: { v: View; set: (v: View) => void }) {
  return (
    <ToggleGroup type="single" size="sm" variant="outline" value={v} onValueChange={(x) => { if (x) set(x as View); }} aria-label="表示方法">
      <ToggleGroupItem value="list" className="h-6 px-2 text-xs">一覧</ToggleGroupItem>
      <ToggleGroupItem value="map" className="h-6 px-2 text-xs">地図</ToggleGroupItem>
    </ToggleGroup>
  );
}

const marked = (rows: number[], m: Set<number> | undefined) => Boolean(m && rows.some((i) => m.has(i)));

// ---- 活動の推移（平常との差） -----------------------------------------------------------------------------

/** ますの見出し（日: 12/19、週: 12/15〜、月: 2026-12）。 */
function stepLabel(t: number, unit: "day" | "week" | "month"): string {
  const s = timeText(t);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return s;
  return unit === "month" ? `${m[1]}-${m[2]}` : `${Number(m[2])}/${Number(m[3])}${unit === "week" ? "〜" : ""}`;
}

export function TrendBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const { cols, list, problem } = useObs(p, a);
  const spec = p.obs?.trend ?? newTrend();
  const [by, setBy] = useState<TrendBy | null>(null);
  const [unit, setUnit] = useState<TrendUnit | null>(null);
  const [view, setView] = useState<View>("list");
  const b = by ?? spec.by;
  const u = unit ?? spec.unit;
  const range = rangeNow();
  const end = rangeEnd(range);
  const areas = masters.areas.value;
  const board = useMemo(() => {
    const where = whereOf(a, cols);
    const { items, size } = trendItems(list, b, spec.all, { placeOf: (i) => placeOf(a, cols, i), where });
    const step = u || trendStep(items.map((x) => x.t));
    return { ...trendsOf(items, step, end), size, where };
  }, [list, b, u, spec.all, end, a, cols, areas]); // eslint-disable-line react-hooks/exhaustive-deps
  if (problem) return <Note className="m-auto text-center">{problem}</Note>;
  const pick = (t: TrendRow, k: number | null, e: React.MouseEvent) => {
    const rows = k === null ? t.rows[t.rows.length - 1] : t.rows[k];
    const word = STEP_WORD[board.unit];
    pickRows(p, r, rows, `${t.label}（${k === null ? `直近の${word}` : stepLabel(board.starts[k], board.unit)}）`, e.ctrlKey || e.metaKey || e.shiftKey);
  };
  const surges = board.list.filter((t) => t.surge).length;
  const head = board.starts.length ? `直近: ${stepLabel(board.starts[board.starts.length - 1], board.unit)}（${STEP_WORD[board.unit]}ごと）・平常は前の ${board.starts.length - 1} ${STEP_WORD[board.unit]}` : "";
  return (
    <div className="obsTrend flex h-full min-h-0 flex-col gap-1">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <NativeSelect size="sm" value={b} aria-label="区分" onChange={(e) => setBy(e.target.value as TrendBy)}>
          {TREND_BYS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}ごと</NativeSelectOption>)}
        </NativeSelect>
        <ToggleGroup type="single" size="sm" variant="outline" value={u || "auto"} onValueChange={(v) => { if (v) setUnit(v === "auto" ? "" : (v as TrendUnit)); }} aria-label="マスの幅">
          {TREND_UNITS.map(([k, l]) => <ToggleGroupItem key={k || "auto"} value={k || "auto"} className="h-6 px-2 text-xs">{l}</ToggleGroupItem>)}
        </ToggleGroup>
        <ViewToggle v={view} set={setView} />
        <span className="trendHead text-muted-foreground">{head}{surges ? <b className="ml-2 text-destructive">急増 {surges}</b> : null}</span>
      </div>
      {!board.list.length ? <Note className="m-auto text-center">{p.empty || "集計する記録なし"}</Note> : view === "map" ? (
        <TrendMap p={p} board={board} by={b} size={board.size} r={r} onPick={pick} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto rounded border">
          <table className="w-full border-separate border-spacing-0 text-xs" aria-label={p.title || "活動の推移"}>
            <thead className="sticky top-0 z-10 bg-background text-muted-foreground">
              <tr>
                <th className="border-b px-2 py-1 text-left font-medium">{TREND_BYS.find(([k]) => k === b)?.[1]}</th>
                <th className="border-b px-1 py-1 text-left font-medium">推移</th>
                <th className="border-b px-1 py-1 text-right font-medium">直近</th>
                <th className="border-b px-1 py-1 text-right font-medium">平常</th>
                <th className="border-b px-2 py-1 text-right font-medium">差</th>
              </tr>
            </thead>
            <tbody>
              {board.list.map((t) => {
                const tone = toneOf(t);
                return (
                  <tr key={t.key} data-tone={tone} className={cn("trendRow cursor-pointer hover:bg-accent/50", t.surge && "bg-destructive/10", marked(t.rows.flat(), r?.marked) && "font-semibold")}
                    onClick={(e) => pick(t, null, e)} title={`${t.label}: 直近 ${t.latest}・平常 ${t.normal.toFixed(1)}・差 ${signed(t.change)}（${tone}）`}>
                    <td className="max-w-48 overflow-hidden border-b px-2 py-0.5 text-ellipsis whitespace-nowrap">
                      <span className="mr-1.5 inline-block size-2 rounded-full align-middle" style={{ background: TONE_COLORS[tone] }} />{t.label}
                    </td>
                    <td className="border-b px-1 py-0.5"><Spark t={t} starts={board.starts} unit={board.unit} onPick={(k, e) => { e.stopPropagation(); pick(t, k, e); }} /></td>
                    <td className="border-b px-1 py-0.5 text-right tabular-nums">{t.latest}</td>
                    <td className="border-b px-1 py-0.5 text-right tabular-nums text-muted-foreground">{t.normal.toFixed(1)}</td>
                    <td className={cn("border-b px-2 py-0.5 text-right tabular-nums", t.surge ? "font-semibold text-destructive" : t.change > 0 ? "" : "text-muted-foreground")}>{signed(t.change)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(1)}`;

/** 小さな推移（ますごとの棒。直近は色付き、平常の線）。 */
function Spark({ t, starts, unit, onPick }: { t: TrendRow; starts: number[]; unit: "day" | "week" | "month"; onPick: (k: number, e: React.MouseEvent) => void }) {
  const max = Math.max(1, ...t.counts, t.normal);
  const h = 18;
  const n = t.counts.length;
  const color = TONE_COLORS[toneOf(t)];
  return (
    <svg viewBox={`0 0 ${n} ${h}`} preserveAspectRatio="none" className="trendSpark block w-28" style={{ height: h }} role="img" aria-label={`推移: ${t.counts.join("・")}`}>
      {t.counts.map((c, k) => (
        <rect key={k} x={k + 0.12} width={0.76} y={h - (c / max) * h} height={Math.max(0.5, (c / max) * h)} fill={k === n - 1 ? color : "var(--muted-foreground, #888)"} opacity={k === n - 1 ? 1 : 0.45}
          className="cursor-pointer" onClick={(e) => onPick(k, e)}>
          <title>{`${stepLabel(starts[k], unit)}: ${c}`}</title>
        </rect>
      ))}
      <line x1={0} x2={n - 1} y1={h - (t.normal / max) * h} y2={h - (t.normal / max) * h} stroke="currentColor" strokeWidth={0.6} vectorEffect="non-scaling-stroke" strokeDasharray="2 2" opacity={0.7} />
    </svg>
  );
}

/** 地図: 格子・地名は形を塗り（急増は赤）、ほかは直近の記録の位置を、その鍵の見え方の色で。 */
function TrendMap({ p, board, by, size, r, onPick }: {
  p: Panel; board: ReturnType<typeof trendsOf> & { where: (i: number) => [number, number] | null }; by: TrendBy; size: number;
  r?: st.PanelResult; onPick: (t: TrendRow, k: number | null, e: React.MouseEvent) => void;
}) {
  const areas = masters.areas.value;
  const { layers, keyOf } = useMemo(() => {
    const columns = ["表示方法", "名前", "直近", "平常", "差", "SHAPE"];
    const rows: unknown[][] = [];
    const keyOf: { t: TrendRow; record?: number }[] = [];
    const row = (t: TrendRow, shape: string, record?: number) => {
      rows.push([toneOf(t), t.label, t.latest, Math.round(t.normal * 10) / 10, Math.round(t.change * 10) / 10, shape]);
      keyOf.push({ t, record });
    };
    let draw: "point" | "area" = "point";
    if (by === "grid") {
      draw = "area";
      for (const t of board.list) row(t, gridWkt(t.key, size));
    } else if (by === "place") {
      const shapes = new Map((areas?.areas ?? []).filter((x) => x.shape).map((x) => [x.name, x.shape]));
      const anyShape = board.list.some((t) => shapes.has(t.label));
      if (anyShape) {
        draw = "area";
        for (const t of board.list) { const s = shapes.get(t.label); if (s) row(t, s); }
      }
    }
    if (!rows.length) {
      for (const t of board.list) {
        for (const i of t.rows[t.rows.length - 1]) {
          const at = board.where(i);
          if (at) row(t, `POINT (${at[0]} ${at[1]})`, i);
        }
      }
      draw = "point";
    }
    const colors = Object.fromEntries((Object.keys(TONE_COLORS) as TrendTone[]).map((k) => [k, TONE_COLORS[k]]));
    const layers: MiniLayer[] = [{ key: "trend", title: p.title || "活動の推移", columns, rows, spec: miniSpec("表示方法", draw, "表示方法", colors) }];
    return { layers, keyOf };
  }, [board, by, size, areas, p.title]);
  if (!layers[0].rows.length) return <Note className="m-auto text-center">位置の分かる記録なし（形状 SHAPE の列）</Note>;
  const sel = new Map([["trend", new Set(keyOf.flatMap((x, k) => (marked(x.record !== undefined ? [x.record] : x.t.rows[x.t.rows.length - 1], r?.marked) ? [k] : [])))]]);
  return (
    <MiniMap layers={layers} fit={`${by}|${board.starts[0] ?? ""}|${board.list.length}`} selected={sel}
      onPick={(_k, row, add) => { const x = keyOf[row]; if (x) onPick(x.t, null, { ctrlKey: add } as React.MouseEvent); }} />
  );
}

// ---- 個体のいつもと違う動き --------------------------------------------------------------------------------

export function UnusualBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const { cols, list, problem } = useObs(p, a);
  const spec = p.obs?.unusual ?? newUnusual();
  const [view, setView] = useState<View>("list");
  const range = rangeNow();
  const end = rangeEnd(range) ?? Date.now();
  const res = useMemo(() => unusualOf(list, whereOf(a, cols), spec, end), [list, a, cols, spec.days, spec.factor, spec.km, spec.gap, Math.floor(end / 60000)]); // eslint-disable-line react-hooks/exhaustive-deps
  if (problem) return <Note className="m-auto text-center">{problem}</Note>;
  const pick = (rows: number[], label: string, e: React.MouseEvent | { ctrlKey: boolean }) => pickRows(p, r, rows, label, Boolean(e.ctrlKey || ("metaKey" in e && e.metaKey) || ("shiftKey" in e && e.shiftKey)));
  const head = `確認した個体 ${res.checked}${res.few ? `（記録の少ない ${res.few} は対象外）` : ""}・いつもと違う ${res.list.length}`;
  return (
    <div className="obsUnusual flex h-full min-h-0 flex-col gap-1">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <ViewToggle v={view} set={setView} />
        <span className="unusualHead text-muted-foreground">{head}</span>
      </div>
      {!res.list.length ? <Note className="m-auto text-center">{p.empty || "いつもと違う個体なし"}</Note> : view === "map" ? (
        <UnusualMap res={res} r={r} onPick={(rows, label, add) => pick(rows, label, { ctrlKey: add })} />
      ) : (
        <ul className="min-h-0 flex-1 overflow-auto rounded border text-xs" aria-label={p.title || "いつもと違う動き"}>
          {res.list.map((u) => (
            <li key={u.who}>
              <button type="button" data-who={u.who} onClick={(e) => pick(u.rows, u.name, e)}
                className={cn("unusualItem flex w-full flex-col gap-0.5 border-b px-2 py-1.5 text-left hover:bg-accent/50", marked(u.rows, r?.marked) && "bg-accent/40")}>
                <span className="flex items-baseline gap-2">
                  <b className="overflow-hidden text-ellipsis whitespace-nowrap">{u.name}</b>
                  <span className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{u.kind}</span>
                  {u.lastSeen ? <span className="ml-auto shrink-0 text-muted-foreground">最後の確認 {timeText(u.lastSeen.t)}（{agoText(u.lastSeen.t)}）</span> : null}
                </span>
                {u.hits.map((h) => (
                  <span key={h.kind} data-kind={h.kind} className={cn("unusualHit inline-flex items-center gap-1.5", h.kind === "場所" ? "text-destructive" : "text-warning")}>
                    <span className={cn("rounded px-1 text-[10px] font-semibold text-white", h.kind === "場所" ? "bg-destructive" : "bg-warning")}>{h.kind}</span>{h.text}
                  </span>
                ))}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const UNUSUAL_COLORS = { いつもの範囲: "#2563eb", 外れた場所: "#dc2626", 確認なし: "#f59e0b" };

function UnusualMap({ res, r, onPick }: { res: ReturnType<typeof unusualOf>; r?: st.PanelResult; onPick: (rows: number[], label: string, add: boolean) => void }) {
  const { layers, back } = useMemo(() => {
    const columns = ["区分", "名前", "説明", "SHAPE"];
    const shapes: unknown[][] = [];
    const points: unknown[][] = [];
    const back: { shapes: number[]; points: number[] } = { shapes: [], points: [] };
    res.list.forEach((u, k) => {
      const say = u.hits.map((h) => h.text).join("／");
      if (u.usual && u.spreadKm !== null) {
        shapes.push(["通常の範囲", u.name, `通常は ${kmText(u.spreadKm)} 以内`, circleWkt(u.usual, Math.max(0.05, u.spreadKm))]);
        back.shapes.push(k);
      }
      const far = u.hits.some((h) => h.kind === "場所");
      if (far && u.usual && u.latest) {
        shapes.push(["通常の範囲外の場所", u.name, say, `LINESTRING (${u.usual[0]} ${u.usual[1]}, ${u.latest[0]} ${u.latest[1]})`]);
        back.shapes.push(k);
      }
      if (u.latest) {
        points.push([far ? "通常の範囲外の場所" : "確認なし", u.name, say, `POINT (${u.latest[0]} ${u.latest[1]})`]);
        back.points.push(k);
      }
    });
    const layers: MiniLayer[] = [
      { key: "usual", title: "通常の範囲", columns, rows: shapes, spec: miniSpec("区分", "area", "区分", UNUSUAL_COLORS) },
      { key: "latest", title: "最後の確認", columns, rows: points, spec: miniSpec("区分", "point", "区分", UNUSUAL_COLORS) },
    ].filter((l) => l.rows.length);
    return { layers, back };
  }, [res]);
  if (!layers.length) return <Note className="m-auto text-center">位置の分かる記録なし（形状 SHAPE の列）</Note>;
  const on = (k: number) => marked(res.list[k].rows, r?.marked);
  const sel = new Map([["usual", new Set(back.shapes.flatMap((k, i) => (on(k) ? [i] : [])))], ["latest", new Set(back.points.flatMap((k, i) => (on(k) ? [i] : [])))]]);
  return (
    <MiniMap layers={layers} fit={`${res.list.length}|${res.checked}`} selected={sel}
      onPick={(key, row, add) => { const k = (key === "usual" ? back.shapes : back.points)[row]; const u = res.list[k]; if (u) onPick(u.rows, u.name, add); }} />
  );
}

// ---- 2 時期の変化 ------------------------------------------------------------------------------------------

/** 日（12/19。year は年も: 2025/12/19）。 */
const dayOf = (t: number, year: boolean) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(timeText(t)); return m ? `${year ? `${m[1]}/` : ""}${Number(m[2])}/${Number(m[3])}` : ""; };
const spanText = (s: [number, number], year: boolean) => `${dayOf(s[0], year)}〜${dayOf(s[1], year)}`;

export function ChangeBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const { cols, list, problem } = useObs(p, a);
  const spec = p.obs?.change ?? newChange();
  const [view, setView] = useState<View>("list");
  const [span, setSpan] = useState<number | null>(null);
  const [back, setBack] = useState<ChangeBack | null>(null);
  const [only, setOnly] = useState<ChangeKind | "">("");
  const range = rangeNow();
  const sp = span ?? spec.span;
  const bk = back ?? spec.back;
  // 開いたままで日付が変わったら、期間も新しい今日までに（読み直しで描き直すとき）
  const today = bucketStart(Date.now(), "day");
  const spans = useMemo(() => periodsOf(sp, bk, range, today), [sp, bk, range?.[0], range?.[1], today]); // eslint-disable-line react-hooks/exhaustive-deps
  const res = useMemo(() => changesOf(list, whereOf(a, cols), spans, spec.km), [list, a, cols, spans, spec.km]);
  if (problem) return <Note className="m-auto text-center">{problem}</Note>;
  // 前と後が年をまたぐ（1 年前と比べる・年明け）: 年も書く
  const year = timeText(spans.a[0]).slice(0, 4) !== timeText(spans.b[1]).slice(0, 4);
  const items = only ? res.items.filter((x) => x.what === only) : res.items;
  const pick = (rows: number[], label: string, add: boolean) => pickRows(p, r, rows, label, add);
  return (
    <div className="obsChange flex h-full min-h-0 flex-col gap-1">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <NativeSelect size="sm" value={String(sp)} aria-label="後の期間" onChange={(e) => setSpan(Number(e.target.value))}>
          {CHANGE_SPANS.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>後: {l}</NativeSelectOption>)}
        </NativeSelect>
        <NativeSelect size="sm" value={bk} aria-label="前の期間" onChange={(e) => setBack(e.target.value as ChangeBack)}>
          {CHANGE_BACKS.map(([k, l]) => <NativeSelectOption key={k} value={k}>前: {l}</NativeSelectOption>)}
        </NativeSelect>
        <ViewToggle v={view} set={setView} />
        <span className="changeSpans text-muted-foreground">前 {spanText(spans.a, year)} → 後 {spanText(spans.b, year)}</span>
      </div>
      <div className="changeCounts flex shrink-0 flex-wrap gap-1 text-xs" role="group" aria-label="変化の数">
        {CHANGE_KINDS.map((k) => (
          <button key={k} type="button" data-kind={k} aria-pressed={only === k} onClick={() => setOnly(only === k ? "" : k)}
            className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 hover:bg-accent", only === k && "bg-accent font-semibold")}>
            <span className="inline-block size-2.5 rounded-full" style={{ background: CHANGE_COLORS[k] }} />{k} {res.counts[k]}
          </button>
        ))}
      </div>
      {!items.length ? <Note className="m-auto text-center">{p.empty || "2 つの期間に観測記録なし"}</Note> : view === "map" ? (
        <ChangeMap items={items} r={r} onPick={pick} />
      ) : (
        <ul className="min-h-0 flex-1 overflow-auto rounded border text-xs" aria-label={p.title || "2 時期の変化"}>
          {items.map((x) => (
            <li key={x.who}>
              <button type="button" data-kind={x.what} onClick={(e) => pick(x.rows, `${x.name}（${x.what}）`, e.ctrlKey || e.metaKey || e.shiftKey)}
                className={cn("changeItem flex w-full items-baseline gap-2 border-b px-2 py-1 text-left hover:bg-accent/50", marked(x.rows, r?.marked) && "bg-accent/40")}>
                <span className="w-16 shrink-0 rounded px-1 text-center text-[10px] font-semibold text-white" style={{ background: CHANGE_COLORS[x.what], color: x.what === "確認なし" ? "#3f3f46" : undefined }}>{x.what}</span>
                <b className="overflow-hidden text-ellipsis whitespace-nowrap">{x.name}</b>
                <span className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{x.kind}</span>
                <span className="ml-auto shrink-0 text-muted-foreground">{changeWords(x, year)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function changeWords(x: ReturnType<typeof changesOf>["items"][number], year: boolean): string {
  switch (x.what) {
    case "動いた": return `${x.km !== null ? kmText(x.km) : ""}（${dayOf(x.a!.t, year)} → ${dayOf(x.b!.t, year)}）`;
    case "変わらない": return x.km !== null ? `${kmText(x.km)}` : "";
    case "増えた": return `後 ${dayOf(x.b!.t, year)} 在`;
    case "消えた": return `前 ${dayOf(x.a!.t, year)} 在 → 後は不在`;
    case "確認なし": return `前 ${dayOf(x.a!.t, year)} 在 → 後は記録なし`;
  }
}

function ChangeMap({ items, r, onPick }: { items: ReturnType<typeof changesOf>["items"]; r?: st.PanelResult; onPick: (rows: number[], label: string, add: boolean) => void }) {
  const { layers, back } = useMemo(() => {
    const columns = ["変化", "名前", "SHAPE"];
    const lines: unknown[][] = [];
    const points: unknown[][] = [];
    const back = { lines: [] as number[], points: [] as number[] };
    items.forEach((x, k) => {
      const at = x.what === "消えた" || x.what === "確認なし" ? x.a?.at : x.b?.at ?? x.a?.at;
      if (x.what === "動いた" && x.a?.at && x.b?.at) {
        lines.push([x.what, x.name, `LINESTRING (${x.a.at[0]} ${x.a.at[1]}, ${x.b.at[0]} ${x.b.at[1]})`]);
        back.lines.push(k);
      }
      if (at) {
        points.push([x.what, x.name, `POINT (${at[0]} ${at[1]})`]);
        back.points.push(k);
      }
    });
    const layers: MiniLayer[] = [
      { key: "moves", title: "動き", columns, rows: lines, spec: miniSpec("変化", "area", "変化", CHANGE_COLORS) },
      { key: "things", title: "個体", columns, rows: points, spec: miniSpec("変化", "point", "変化", CHANGE_COLORS) },
    ].filter((l) => l.rows.length);
    return { layers, back };
  }, [items]);
  if (!layers.length) return <Note className="m-auto text-center">位置の分かる記録なし（形状 SHAPE の列）</Note>;
  const on = (k: number) => marked(items[k].rows, r?.marked);
  const sel = new Map([["moves", new Set(back.lines.flatMap((k, i) => (on(k) ? [i] : [])))], ["things", new Set(back.points.flatMap((k, i) => (on(k) ? [i] : [])))]]);
  return (
    <MiniMap layers={layers} fit={`${items.length}|${items[0]?.who ?? ""}`} selected={sel}
      onPick={(key, row, add) => { const k = (key === "moves" ? back.lines : back.points)[row]; const x = items[k]; if (x) onPick(x.rows, `${x.name}（${x.what}）`, add); }} />
  );
}
