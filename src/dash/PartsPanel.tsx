// MIKAGE の観測記録の分析のパネル「可動部」: 記録の時点の平面図（PartsPlan.tsx）と、分類の平面図の可動部ごとに、いまの一覧（対象物 × 可動部の最新の状態・角度・位置、
// 前の記録から変わったところに ●）・状態の推移（日・週ごとの対象物の数の積み上げと平常との差）・変わった記録。
// MIKAGE の「可動部の状態」（観測記録 ▸ 可動部の状態…）と同じ決まり（obs-parts.ts）。押すとその記録を選ぶ。
import { Fragment, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Answer } from "../ui/sql/state";
import { msAt, timeText } from "../core/zone";
import type { Panel } from "./model";
import { type PartsUnit, type PartsView, PARTS_UNITS, PARTS_VIEWS, newParts } from "./obs-more";
import {
  type OwnParts, type PartDef, type PartRec, type PartValue, TURN, UNSAID, UNSAID_COLOR, classParts, classesWithParts, colorOf, frontOf, angleText, having, nowTable, partBoard,
  partChanges, partsOf, posText, under, valueText, valuesByRecord,
} from "./obs-parts";
import { TONE_COLORS, toneOf } from "./obs-trend";
import type { ObsCols, ObsRow } from "./obs";
import { pickRows, rangeNow, useObs } from "./ObsPanels";
import { PlanBody } from "./PartsPlan";
import type { PlanRec } from "./parts-plan";
import * as book from "./parts-book";
import * as st from "./state";

const dayAt = (d: string | undefined, next = false): number | null => {
  const m = d ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(d) : null;
  return m ? msAt(Number(m[1]), Number(m[2]), Number(m[3]) + (next ? 1 : 0)) - (next ? 1 : 0) : null;
};
const md = (t: number) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(timeText(t)); return m ? `${Number(m[2])}/${Number(m[3])}` : ""; };

/**
 * 記録 → 数える記録（在・日時あり・1 つの対象物。数量 2 以上のまとめた記録は除く）と可動部の値。
 * 対象物はモノ ID、なければ記録そのもの（MIKAGE の part_stats と同じ）
 */
function partRecs(a: Answer, cols: ObsCols, list: ObsRow[], values: Map<string, PartValue[]>): PlanRec[] {
  const ri = cols.record ? a.columns.indexOf(cols.record) : -1;
  const oi = cols.object ? a.columns.indexOf(cols.object) : -1;
  const mi = cols.member ? a.columns.indexOf(cols.member) : -1;
  const qi = a.columns.findIndex((c) => /^(quantity|数量)$/i.test(c));
  return list.filter((o) => o.state === "在" && o.t !== null && !(qi >= 0 && Number(a.rows[o.i][qi]) >= 2)).map((o) => {
    const id = ri >= 0 ? String(a.rows[o.i][ri] ?? "").trim() : "";
    const object = oi >= 0 ? String(a.rows[o.i][oi] ?? "").trim() : "";
    return { i: o.i, id, key: id || `#${o.i}`, object, thing: object || `#${id || o.i}`, name: o.name, kind: o.kind, member: mi >= 0 ? String(a.rows[o.i][mi] ?? "").trim() : "", t: o.t!, values: values.get(id) ?? [] };
  });
}

export function PartsBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const { cols, list, problem } = useObs(p, a);
  const spec = p.obs?.parts ?? newParts();
  const [kind, setKind] = useState<string | null>(null);
  const [view, setView] = useState<PartsView | null>(null);
  const [partId, setPartId] = useState<string | null>(null);
  const [unit, setUnit] = useState<PartsUnit | null>(null);
  const b = book.book.value;
  const loading = book.state.value;
  useEffect(() => { if (!b && loading === "idle") void book.load(); }, [b, loading]);
  const range = rangeNow();
  const start = dayAt(range?.[0]);
  const end = dayAt(range?.[1], true);
  const values = useMemo(() => valuesByRecord(b?.rows ?? []), [b]);
  const recs = useMemo(() => (b ? partRecs(a, cols, list, values) : []), [b, list, a, cols, values]);
  const v = view ?? spec.view;
  // 平面図は、ほかのパネルで 1 件に絞られていても前後の記録を並べる: 絞り込む前の答えから
  const full = v === "plan" && r?.base ? r.base : null;
  const none = useMemo(() => ({ ...a, columns: [], rows: [] }), [a]);
  const whole = useObs(p, full ?? none);
  const wide = useMemo(() => (full ? partRecs(full, whole.cols, whole.list, values) : recs), [full, whole, values, recs]);
  const focus = useMemo(() => {
    if (v !== "plan") return null;
    if (full) return new Set(recs.map((o) => o.key));
    return p.link === "highlight" && r?.marked?.size ? new Set(recs.filter((o) => r.marked!.has(o.i)).map((o) => o.key)) : null;
  }, [v, full, recs, p.link, r?.marked]);
  const classes = useMemo(() => (b ? classesWithParts(b.plans, focus && !full ? recs.filter((o) => focus.has(o.key)) : recs) : []), [b, recs, focus, full]);
  const cls = kind && classes.some(([k]) => k === kind) ? kind : (spec.kind && classes.some(([k]) => k === spec.kind) ? spec.kind : classes[0]?.[0] ?? "");
  const inClass = useMemo(() => (v === "plan" ? wide.filter((o) => under(o.kind, cls)) : []), [v, wide, cls]);
  const defs = useMemo((): PartDef[] => (b && cls ? classParts(b.plans, cls) : []), [b, cls]);
  // 個体が自分の平面図を持つときだけ、対象物ごとの可動部を見る
  const own = useMemo((): OwnParts | undefined => (b?.plans.members ? (o) => partsOf(b.plans, o) : undefined), [b]);
  const mine = useMemo(() => recs.filter((o) => under(o.kind, cls)), [recs, cls]);
  if (problem) return <Note className="m-auto text-center">{problem}</Note>;
  if (!cols.record) return <Note className="m-auto text-center">記録 ID（OBS_ID）の列なし。可動部は記録 ID で記録と結ぶ</Note>;
  if (!b) return <Note className="m-auto text-center">{loading === "error" ? `可動部を読めない: ${book.error.value}` : "可動部を読み込み中…"}</Note>;
  if (!classes.length) return <Note className="m-auto text-center">{b.note || (r?.base ? "絞り込んだ中に、平面図に可動部のある分類の在の記録なし" : "平面図に可動部のある分類の記録なし（分類体系の「可動部（平面図）」）")}</Note>;
  const pick = (rows: number[], label: string, e: React.MouseEvent) => pickRows(p, r, rows, label, e.ctrlKey || e.metaKey || e.shiftKey);
  const front = frontOf(cls);
  return (
    <div className="obsParts flex h-full min-h-0 flex-col gap-1">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <NativeSelect size="sm" value={cls} aria-label="分類" onChange={(e) => { setKind(e.target.value); setPartId(null); }}>
          {classes.map(([k, n]) => <NativeSelectOption key={k} value={k}>{k}（{n}）</NativeSelectOption>)}
        </NativeSelect>
        <ToggleGroup type="single" size="sm" variant="outline" value={v} onValueChange={(x) => { if (x) setView(x as PartsView); }} aria-label="見せ方">
          {PARTS_VIEWS.map(([k, l]) => <ToggleGroupItem key={k} value={k} className="h-6 px-2 text-xs">{l}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      {v === "plan" ? <PlanBody key={cls} p={p} r={r} plans={b.plans} recs={inClass} focus={focus} start={start} end={end} column={cols.record} />
        : v === "now" ? <NowTable p={p} recs={mine} defs={defs} own={own} start={start} end={end} front={front} r={r} onPick={pick} />
          : v === "trend" ? <Board recs={mine} defs={defs} own={own} part={partId ?? spec.part} setPart={setPartId} unit={unit ?? spec.unit} setUnit={setUnit} start={start} end={end} onPick={pick} />
            : <Changes p={p} recs={mine} defs={defs} own={own} start={start} end={end} r={r} onPick={pick} />}
    </div>
  );
}

function Chip({ d, v, front, lacks }: { d: PartDef; v: PartValue | undefined; front: string; lacks?: boolean }) {
  // MIKAGE の「可動部の状態」と同じ: 記録なしと、その対象物にない部品（—）を分ける
  if (!v) return <span className="text-muted-foreground">{lacks ? "—" : UNSAID}</span>;
  const color = v.state ? colorOf(d, v.state) : undefined;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {color ? <span className="inline-block size-2.5 shrink-0 rounded-sm" style={{ background: color }} /> : null}
      {[v.state, posText(v.pos, d), v.angle !== null ? angleText(v.angle, front) : "", v.value !== null ? valueText({ ...v, state: "", angle: null, pos: null }, d) : ""].filter(Boolean).join("・")}
    </span>
  );
}

function NowTable({ p, recs, defs, own, start, end, front, r, onPick }: {
  p: Panel; recs: PartRec[]; defs: PartDef[]; own?: OwnParts; start: number | null; end: number | null; front: string; r?: st.PanelResult; onPick: (rows: number[], label: string, e: React.MouseEvent) => void;
}) {
  const rows = useMemo(() => nowTable(recs, defs, start, end, TURN, own), [recs, defs, own, start, end]);
  if (!rows.length) return <Note className="m-auto text-center">{p.empty || "期間の中にこの分類の記録なし"}</Note>;
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded border">
      <table className="partsNow w-full border-separate border-spacing-0 text-xs" aria-label="いまの一覧">
        <thead className="sticky top-0 z-10 bg-background text-muted-foreground">
          <tr>
            <th className="sticky left-0 z-20 border-b bg-background px-2 py-1 text-left font-medium">対象物</th>
            <th className="border-b px-2 py-1 text-left font-medium">最後の記録</th>
            {defs.map((d) => <th key={d.id} className="border-b px-2 py-1 text-left font-medium whitespace-nowrap">{d.name}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((x) => (
            <tr key={x.thing} data-thing={x.thing} onClick={(e) => onPick([x.rec.i], x.name, e)}
              className={cn("cursor-pointer hover:bg-accent/50", r?.marked?.has(x.rec.i) && "bg-accent/40 font-semibold")}>
              <th className="sticky left-0 border-b bg-background px-2 py-0.5 text-left font-normal whitespace-nowrap">{x.name}</th>
              <td className="border-b px-2 py-0.5 whitespace-nowrap text-muted-foreground">{timeText(x.rec.t)}</td>
              {defs.map((d) => {
                const ch = x.changes.get(d.id);
                return (
                  <td key={d.id} className="border-b px-2 py-0.5" title={ch ? `前の記録から ${ch}` : x.lacks.has(d.id) ? "この対象物にない部品（個体の平面図）" : undefined}>
                    <span className="inline-flex items-center gap-1">
                      <Chip d={x.parts.get(d.id) ?? d} v={x.values.get(d.id)} front={front} lacks={x.lacks.has(d.id)} />
                      {ch ? <span className="partChanged text-destructive" aria-label={`変わった: ${ch}`}>●</span> : null}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Board({ recs: all, defs, own, part, setPart, unit, setUnit, start, end, onPick }: {
  recs: PartRec[]; defs: PartDef[]; own?: OwnParts; part: string; setPart: (id: string) => void; unit: PartsUnit; setUnit: (u: PartsUnit) => void;
  start: number | null; end: number | null; onPick: (rows: number[], label: string, e: React.MouseEvent) => void;
}) {
  const withStates = defs.filter((d) => d.states.length);
  const d = withStates.find((x) => x.id === part) ?? withStates[0] ?? defs[0];
  const recs = useMemo(() => (d ? having(all, d, own) : all), [all, d, own]);
  const board = useMemo(() => (d ? partBoard(recs, d, unit, start, end) : null), [recs, d, unit, start, end]);
  if (!d || !board) return <Note className="m-auto text-center">状態のある可動部なし</Note>;
  const n = board.starts.length;
  const tops = board.starts.map((_t, i) => board.states.reduce((s, x) => s + (board.counts.get(x)?.[i] ?? 0), 0));
  const max = Math.max(1, ...tops);
  const H = 120;
  const color = (s: string) => (s === UNSAID ? UNSAID_COLOR : colorOf(d, s));
  return (
    <div className="partsBoard flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
      <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
        <NativeSelect size="sm" value={d.id} aria-label="可動部" onChange={(e) => setPart(e.target.value)}>
          {(withStates.length ? withStates : defs).map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.name}</NativeSelectOption>)}
        </NativeSelect>
        <ToggleGroup type="single" size="sm" variant="outline" value={unit} onValueChange={(x) => { if (x) setUnit(x as PartsUnit); }} aria-label="ますの幅">
          {PARTS_UNITS.map(([k, l]) => <ToggleGroupItem key={k} value={k} className="h-6 px-2 text-xs">{l}</ToggleGroupItem>)}
        </ToggleGroup>
        <span className="text-muted-foreground">対象物 {board.things}・記録 {board.records}</span>
      </div>
      <div className="flex shrink-0 flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        {board.states.map((s) => <span key={s} className="inline-flex items-center gap-1"><span className="inline-block size-2.5 rounded-sm" style={{ background: color(s), backgroundImage: s === UNSAID ? "repeating-linear-gradient(135deg, #fff6 0 1px, transparent 1px 3px)" : undefined }} />{s}</span>)}
      </div>
      {n ? (
        <svg viewBox={`0 0 ${n} ${H}`} preserveAspectRatio="none" className="partsBars block w-full shrink-0" style={{ height: H }} role="img" aria-label={`${d.name}の状態の推移`}>
          {board.starts.map((t, i) => {
            let y = H;
            return (
              <g key={t}>
                {board.states.map((s) => {
                  const c = board.counts.get(s)?.[i] ?? 0;
                  if (!c) return null;
                  const h = (c / max) * (H - 4);
                  y -= h;
                  return (
                    <rect key={s} x={i + 0.1} width={0.8} y={y} height={h} fill={color(s)} opacity={s === UNSAID ? 0.6 : 1} className="cursor-pointer"
                      onClick={(e) => onPick(recs.filter((o) => o.t >= t && o.t < (board.starts[i + 1] ?? Infinity) && (end === null || o.t <= end)).map((o) => o.i), `${d.name} ${md(t)}`, e)}>
                      <title>{`${md(t)}${unit === "week" ? "〜" : ""} ${s}: ${c}`}</title>
                    </rect>
                  );
                })}
              </g>
            );
          })}
        </svg>
      ) : <Note>期間の中に記録なし</Note>}
      {n ? <div className="flex shrink-0 justify-between text-[11px] text-muted-foreground"><span>{md(board.starts[0])}</span><span>{md(board.starts[n - 1])}{unit === "week" ? "〜" : ""}</span></div> : null}
      {board.trends.length ? (
        <table className="partsTrends mt-1 w-full shrink-0 text-xs" aria-label="平常との差">
          <caption className="text-left font-semibold">平常との差（直近の{unit === "week" ? "週" : "日"}と前の 8 {unit === "week" ? "週" : "日"}）</caption>
          <tbody>
            {board.trends.map((t) => (
              <tr key={t.key} data-tone={toneOf(t)} className={cn(t.surge && "font-semibold text-destructive")}>
                <td className="py-0.5 pr-2"><span className="mr-1 inline-block size-2.5 rounded-sm align-middle" style={{ background: color(t.key) }} />{t.key}</td>
                <td className="py-0.5 pr-2 tabular-nums">直近 {t.latest}・平常 {t.normal.toFixed(1)}・差 {t.change >= 0 ? "+" : "−"}{Math.abs(t.change).toFixed(1)}</td>
                <td className="py-0.5">{t.surge ? <span style={{ color: TONE_COLORS.急増 }}>急増</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

function Changes({ p, recs, defs, own, start, end, r, onPick }: {
  p: Panel; recs: PartRec[]; defs: PartDef[]; own?: OwnParts; start: number | null; end: number | null; r?: st.PanelResult; onPick: (rows: number[], label: string, e: React.MouseEvent) => void;
}) {
  const list = useMemo(() => partChanges(recs.filter((o) => end === null || o.t <= end), defs, start, TURN, own), [recs, defs, own, start, end]);
  if (!list.length) return <Note className="m-auto text-center">{p.empty || "期間の中に可動部の変わった記録なし"}</Note>;
  return (
    <div className="min-h-0 flex-1 overflow-auto rounded border">
      <table className="partsChanges w-full border-separate border-spacing-0 text-xs" aria-label="変わった記録">
        <thead className="sticky top-0 bg-background text-muted-foreground">
          <tr>{["撮像日時", "対象物", "可動部", "変化"].map((h) => <th key={h} className="border-b px-2 py-1 text-left font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {list.map((c, k) => (
            <Fragment key={k}>
              <tr onClick={(e) => onPick([c.rec.i], `${c.rec.name} ${c.part}`, e)} className={cn("cursor-pointer hover:bg-accent/50", r?.marked?.has(c.rec.i) && "bg-accent/40 font-semibold")}>
                <td className="border-b px-2 py-0.5 whitespace-nowrap">{timeText(c.rec.t)}</td>
                <td className="border-b px-2 py-0.5 whitespace-nowrap">{c.rec.name}</td>
                <td className="border-b px-2 py-0.5 whitespace-nowrap">{c.part}</td>
                <td className="border-b px-2 py-0.5">{c.what}</td>
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
