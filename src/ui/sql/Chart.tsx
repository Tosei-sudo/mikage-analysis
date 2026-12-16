// 結果のグラフ（SVG）。棒・折れ線・散布図・ヒストグラム。表と選んだ行を共有する（グラフで選ぶと表でも選ばれる）。
// 色は決まった順の 8 色（--s1〜--s8）。散布図の色分けは 3 つまで（ほかは「その他」）。軸と目盛りは控えめに。
import { useEffect, useMemo, useRef, useState, type ReactElement, type MouseEvent as ReactMouseEvent } from "react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { CHART } from "./parts";
import { clockText, dayText, msOfText } from "../../core/zone";

export type ChartKind = "bar" | "line" | "scatter" | "hist";
export interface ChartSpec {
  kind: ChartKind;
  x: number;
  /** 棒・折れ線の値の列（-1 は件数）。 */
  ys: number[];
  /** 色分けの列（-1 はなし）。 */
  color: number;
}

export const SLOTS = 8;
/** 小さな枠（ダッシュボードのパネル。パネルの枠があるので線なし）。 */
const SMALL_BOX = "min-h-[100px] rounded-none border-0 bg-transparent p-0";
const SCATTER_SLOTS = 3;
const MAX_BARS = 40;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/;

export function columnKinds(columns: string[], rows: SqlValue[][]): ("number" | "date" | "text")[] {
  return columns.map((_c, i) => {
    let n = 0, num = 0, date = 0;
    for (const r of rows.slice(0, 2000)) {
      const v = r[i];
      if (v === null) continue;
      n++;
      if (isNum(v) || typeof v === "bigint") num++;
      else if (typeof v === "string" && DATE.test(v)) date++;
    }
    if (!n) return "text";
    if (num === n) return "number";
    if (date >= n * 0.9) return "date";
    return "text";
  });
}

/** 結果に合うグラフ（文字の列と数の列 → 棒、日付 → 折れ線、数 2 つ → 散布図、数 1 つ → ヒストグラム）。 */
/** SPARQL の結果の、接頭辞つきの IRI（地域:NA-000001・種類:建物 など）。 */
const IRI = /^[^\s:]+:\S+$/;

export function autoSpec(columns: string[], rows: SqlValue[][]): ChartSpec {
  const kinds = columnKinds(columns, rows);
  const nums = kinds.flatMap((k, i) => (k === "number" ? [i] : []));
  const date = kinds.indexOf("date");
  // 文字の列は、IRI（SPARQL の「組織:ORG-0001」など）でない列（名前）を先に使う。
  const texts = kinds.flatMap((k, i) => (k === "text" ? [i] : []));
  const iri = (i: number) => rows.slice(0, 200).every((r) => r[i] === null || (typeof r[i] === "string" && IRI.test(r[i] as string)));
  const text = texts.find((i) => !iri(i)) ?? texts[0] ?? -1;
  // 日付と文字の列があれば、文字の列で色分けした折れ線（日ごと・種別ごとの件数など）。
  if (date >= 0) return text >= 0 ? { kind: "line", x: date, ys: [nums.length ? nums[0] : -1], color: text } : { kind: "line", x: date, ys: nums.length ? nums.slice(0, SLOTS) : [-1], color: -1 };
  if (text >= 0) return { kind: "bar", x: text, ys: [nums.length ? nums[0] : -1], color: -1 };
  if (nums.length >= 2) return { kind: "scatter", x: nums[0], ys: [nums[1]], color: -1 };
  if (nums.length === 1) return { kind: "hist", x: nums[0], ys: [], color: -1 };
  return { kind: "bar", x: 0, ys: [-1], color: -1 };
}

/** きりのよい目盛り。 */
export function ticks(lo: number, hi: number, n = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}
export const fmtNum = (v: number) => (Math.abs(v) >= 1e6 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(2) : v.toLocaleString("ja-JP", { maximumFractionDigits: 3 }));
// 表の日時の文字は時刻の表示（日本時間・UTC、core/zone.ts）の時刻。
export const timeOf = (v: unknown) => (typeof v === "string" && DATE.test(v) ? msOfText(v.slice(0, 19)) ?? NaN : isNum(v) ? v : NaN);
const fmtTime = (ms: number, span: number) => (span < 2 * 86400000 ? clockText(ms) : dayText(ms));

interface Props {
  columns: string[];
  rows: SqlValue[][];
  /** 表に出している行（元の番号、表の順）。 */
  view: number[];
  spec: ChartSpec;
  selected: Set<number>;
  onSelect: (rows: number[], add: boolean) => void;
  /** 印ごとの色と添える文字（ダッシュボードの式。鍵は markKeys と同じ）。 */
  look?: Record<string, { color?: string; label?: string }>;
  /** 小さな枠に収める（ダッシュボードのパネル）。 */
  small?: boolean;
}

interface Tip { x: number; y: number; lines: [string, string][] }

export function Chart({ columns, rows, view, spec, selected, onSelect, look, small }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 640, h: 320 });
  const [tip, setTip] = useState<Tip | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(small ? 160 : 320, e.contentRect.width), h: Math.max(small ? 100 : 220, e.contentRect.height - 8) }));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, [small]);
  const some = selected.size > 0;
  const model = useMemo(() => build(columns, rows, view, spec), [columns, rows, view, spec]);
  if (!model) return <div ref={box} className={cn(CHART.box, small && SMALL_BOX)}><Note className="p-2">この結果ではグラフの描画不可（数値の列か行なし）</Note></div>;
  const legend = model.kind === "line" || model.kind === "scatter" ? model.groups : model.kind === "bar" ? model.series.map((name) => ({ name, other: false })) : [];
  const legendH = legend.length >= 2 ? 24 : 0;
  const { w } = size;
  const h = size.h - legendH;
  const m = { l: model.kind === "bar" ? Math.min(220, Math.max(80, model.labelWidth)) : 64, r: 20, t: 12, b: 36 };
  const pw = w - m.l - m.r;
  const ph = h - m.t - m.b;
  const click = (e: ReactMouseEvent, idx: number[]) => onSelect(idx, e.shiftKey || e.ctrlKey || e.metaKey);
  const marks: ReactElement[] = [];
  const axes: ReactElement[] = [];
  const hover = (e: ReactMouseEvent, lines: [string, string][]) => {
    const r = box.current!.getBoundingClientRect();
    setTip({ x: e.clientX - r.left + 12, y: e.clientY - r.top + 12, lines });
  };
  let sx = (v: number) => v;
  let sy = (v: number) => v;
  if (model.kind === "bar") {
    const vals = model.bars.flatMap((b) => b.values);
    const lo = Math.min(0, ...vals);
    const hi = Math.max(0, ...vals);
    const tk = ticks(lo, hi);
    const [d0, d1] = [Math.min(lo, tk[0]), Math.max(hi, tk[tk.length - 1])];
    sx = (v) => m.l + ((v - d0) / (d1 - d0 || 1)) * pw;
    const band = ph / Math.max(1, model.bars.length);
    const series = model.series.length;
    const thick = Math.max(3, Math.min(22, (band - 4) / series));
    for (const v of tk) axes.push(<g key={`t${v}`}><line className={CHART.grid} x1={sx(v)} x2={sx(v)} y1={m.t} y2={m.t + ph} /><text className={CHART.tick} x={sx(v)} y={m.t + ph + 16} textAnchor="middle">{fmtNum(v)}</text></g>);
    axes.push(<line key="zero" className={CHART.axis} x1={sx(0)} x2={sx(0)} y1={m.t} y2={m.t + ph} />);
    model.bars.forEach((b, i) => {
      const y0 = m.t + i * band + (band - thick * series) / 2;
      const on = !some || b.rows.some((r) => selected.has(r));
      axes.push(<text key={`l${i}`} className={CHART.cat} x={m.l - 6} y={m.t + i * band + band / 2 + 4} textAnchor="end">{clip(b.label, m.l - 10)}</text>);
      b.values.forEach((v, s) => {
        const [a, z] = [sx(Math.min(0, v)), sx(Math.max(0, v))];
        const lk = look?.[`b${i}.${s}`];
        if (lk?.label) axes.push(<text key={`v${i}.${s}`} className={CHART.tick} x={z + 4} y={y0 + s * thick + thick / 2 + 4}>{clip(lk.label, 120)}</text>);
        marks.push(<rect key={`b${i}.${s}`} className={cn(CHART.mark, !on && CHART.dim)} x={a} y={y0 + s * thick + 1} width={Math.max(1, z - a)} height={Math.max(1, thick - 2)} rx={Math.min(4, thick / 3)}
          fill={lk?.color ?? `var(--s${(s % SLOTS) + 1})`} onClick={(e) => click(e, b.rows)}
          onMouseMove={(e) => hover(e, [[columns[spec.x], b.label], ...model.series.map((n, k) => [n, fmtNum(b.values[k])] as [string, string]), ["行", `${b.rows.length}`]])}
          onMouseLeave={() => setTip(null)} />);
      });
    });
  } else if (model.kind === "hist") {
    const tk = ticks(model.lo, model.hi);
    const maxN = Math.max(1, ...model.bins.map((b) => b.rows.length));
    const ty = ticks(0, maxN, 4);
    const top = Math.max(maxN, ty[ty.length - 1]);
    sx = (v) => m.l + ((v - model.lo) / (model.hi - model.lo || 1)) * pw;
    sy = (v) => m.t + ph - (v / top) * ph;
    for (const v of ty) axes.push(<g key={`y${v}`}><line className={CHART.grid} x1={m.l} x2={m.l + pw} y1={sy(v)} y2={sy(v)} /><text className={CHART.tick} x={m.l - 6} y={sy(v) + 4} textAnchor="end">{fmtNum(v)}</text></g>);
    for (const v of tk) if (v >= model.lo && v <= model.hi) axes.push(<text key={`x${v}`} className={CHART.tick} x={sx(v)} y={m.t + ph + 16} textAnchor="middle">{fmtNum(v)}</text>);
    model.bins.forEach((b, i) => {
      const on = !some || b.rows.some((r) => selected.has(r));
      const x = sx(b.lo) + 1;
      const lk = look?.[`h${i}`];
      if (lk?.label) axes.push(<text key={`v${i}`} className={CHART.tick} x={(sx(b.lo) + sx(b.hi)) / 2} y={sy(b.rows.length) - 4} textAnchor="middle">{clip(lk.label, 80)}</text>);
      marks.push(<rect key={`h${i}`} className={cn(CHART.mark, !on && CHART.dim)} x={x} y={sy(b.rows.length)} width={Math.max(1, sx(b.hi) - sx(b.lo) - 2)} height={m.t + ph - sy(b.rows.length)} rx={2}
        fill={lk?.color ?? "var(--s1)"} onClick={(e) => click(e, b.rows)} onMouseMove={(e) => hover(e, [[columns[spec.x], `${fmtNum(b.lo)} 〜 ${fmtNum(b.hi)}`], ["行", `${b.rows.length}`]])}
        onMouseLeave={() => setTip(null)} />);
    });
    axes.push(<line key="base" className={CHART.axis} x1={m.l} x2={m.l + pw} y1={m.t + ph} y2={m.t + ph} />);
  } else {
    const { xlo, xhi, ylo, yhi } = model;
    const tx = model.time ? [] : ticks(xlo, xhi);
    const ty = ticks(ylo, yhi);
    const [y0, y1] = [Math.min(ylo, ty[0]), Math.max(yhi, ty[ty.length - 1])];
    sx = (v) => m.l + ((v - xlo) / (xhi - xlo || 1)) * pw;
    sy = (v) => m.t + ph - ((v - y0) / (y1 - y0 || 1)) * ph;
    for (const v of ty) axes.push(<g key={`y${v}`}><line className={CHART.grid} x1={m.l} x2={m.l + pw} y1={sy(v)} y2={sy(v)} /><text className={CHART.tick} x={m.l - 6} y={sy(v) + 4} textAnchor="end">{fmtNum(v)}</text></g>);
    if (model.time) {
      const n = Math.max(2, Math.min(7, Math.floor(pw / 110)));
      for (let i = 0; i < n; i++) {
        const v = xlo + ((xhi - xlo) * i) / (n - 1);
        axes.push(<text key={`x${i}`} className={CHART.tick} x={sx(v)} y={m.t + ph + 16} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}>{fmtTime(v, xhi - xlo)}</text>);
      }
    } else for (const v of tx) axes.push(<text key={`x${v}`} className={CHART.tick} x={sx(v)} y={m.t + ph + 16} textAnchor="middle">{fmtNum(v)}</text>);
    axes.push(<line key="base" className={CHART.axis} x1={m.l} x2={m.l + pw} y1={m.t + ph} y2={m.t + ph} />);
    const xText = (v: number) => (model.time ? fmtTime(v, 0) + (xhi - xlo < 2 * 86400000 ? "" : "") : fmtNum(v));
    model.groups.forEach((g, s) => {
      const color = g.other ? "var(--muted-foreground)" : `var(--s${(s % SLOTS) + 1})`;
      if (model.kind === "line" && g.points.length > 1) {
        marks.push(<path key={`p${s}`} className={CHART.line} d={g.points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join("")} stroke={color} />);
      }
      const dots = model.kind === "scatter" || g.points.length <= 80 || Boolean(look);
      if (!dots) return;
      g.points.forEach((p, i) => {
        const on = !some || p.rows.some((r) => selected.has(r));
        const lk = look?.[`c${s}.${i}`];
        if (lk?.label) axes.push(<text key={`v${s}.${i}`} className={CHART.tick} x={sx(p.x)} y={sy(p.y) - 8} textAnchor="middle">{clip(lk.label, 80)}</text>);
        marks.push(<circle key={`c${s}.${i}`} className={cn(CHART.dot, !on && CHART.dim)} cx={sx(p.x)} cy={sy(p.y)} r={model.kind === "scatter" ? 4 : 3.5} fill={lk?.color ?? color}
          onClick={(e) => click(e, p.rows)}
          onMouseMove={(e) => hover(e, [[columns[spec.x], model.time ? cellText(rows[p.rows[0]][spec.x]) : xText(p.x)], [g.name, fmtNum(p.y)], ...(p.rows.length > 1 ? [["行", `${p.rows.length}`] as [string, string]] : [])])}
          onMouseLeave={() => setTip(null)} />);
      });
    });
    // ドラッグで範囲を選ぶ（散布図は四角、折れ線は横の範囲）。
    const toData = (px: number, py: number) => [xlo + ((px - m.l) / pw) * (xhi - xlo), y0 + ((m.t + ph - py) / ph) * (y1 - y0)];
    const local = (e: ReactMouseEvent) => {
      const r = (e.currentTarget as SVGElement).closest("svg")!.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    axes.unshift(<rect key="hit" className={CHART.hit} x={m.l} y={m.t} width={pw} height={ph}
      onMouseDown={(e) => { const [x, y] = local(e); setDrag({ x0: x, y0: y, x1: x, y1: y }); }}
      onMouseMove={(e) => { if (drag) { const [x, y] = local(e); setDrag({ ...drag, x1: x, y1: y }); } }}
      onMouseUp={(e) => {
        if (!drag) return;
        const [ax, ay] = toData(Math.min(drag.x0, drag.x1), Math.max(drag.y0, drag.y1));
        const [bx, by] = toData(Math.max(drag.x0, drag.x1), Math.min(drag.y0, drag.y1));
        setDrag(null);
        if (Math.abs(drag.x1 - drag.x0) < 4 && Math.abs(drag.y1 - drag.y0) < 4) return onSelect([], false);
        const hit = model.groups.flatMap((g) => g.points).filter((p) => p.x >= ax && p.x <= bx && (model.kind === "line" || (p.y >= ay && p.y <= by))).flatMap((p) => p.rows);
        click(e, [...new Set(hit)]);
      }} />);
    if (drag) {
      const line = model.kind === "line";
      axes.push(<rect key="brush" className={CHART.brush} x={Math.min(drag.x0, drag.x1)} y={line ? m.t : Math.min(drag.y0, drag.y1)} width={Math.abs(drag.x1 - drag.x0)} height={line ? ph : Math.abs(drag.y1 - drag.y0)} />);
    }
  }
  return (
    <div ref={box} className={cn(CHART.box, small && SMALL_BOX)} onMouseLeave={() => { setTip(null); setDrag(null); }}>
      {legend.length >= 2 ? (
        <div className={CHART.legend}>{legend.map((g, s) => <span key={g.name} className="chip inline-flex items-center gap-1"><i className={CHART.swatch} style={{ background: g.other ? "var(--muted-foreground)" : `var(--s${(s % SLOTS) + 1})` }} />{g.name}</span>)}</div>
      ) : null}
      <svg width={w} height={h} role="img" aria-label={`${columns[spec.x]} のグラフ`}>
        {axes}
        {marks}
      </svg>
      {model.note ? <Note className={CHART.note}>{model.note}</Note> : null}
      {tip ? <div className={CHART.tip} style={{ left: tip.x, top: tip.y }}>{tip.lines.map(([k, v]) => <div key={k}><span className="text-muted-foreground">{k}</span> {v}</div>)}</div> : null}
    </div>
  );
}

/** 文字の幅の見込み（11px の文字: 半角 6.5px・全角 11px）。 */
const textWidth = (text: string) => [...text].reduce((s, ch) => s + (ch.charCodeAt(0) < 0x2e80 ? 6.5 : 11), 0);
function clip(text: string, px: number): string {
  if (textWidth(text) <= px) return text;
  let out = "";
  for (const ch of text) {
    if (textWidth(out + ch + "…") > px) break;
    out += ch;
  }
  return out + "…";
}

/** 点（折れ線では同じ横軸の行を足した 1 点）。 */
export interface Point { x: number; y: number; rows: number[] }
export type Model =
  | { kind: "bar"; bars: { label: string; values: number[]; rows: number[] }[]; series: string[]; labelWidth: number; note: string }
  | { kind: "hist"; bins: { lo: number; hi: number; rows: number[] }[]; lo: number; hi: number; note: string; labelWidth: number }
  | { kind: "line" | "scatter"; groups: { name: string; points: Point[]; other: boolean }[]; time: boolean; xlo: number; xhi: number; ylo: number; yhi: number; note: string; labelWidth: number };

export function build(columns: string[], rows: SqlValue[][], view: number[], spec: ChartSpec): Model | null {
  if (!view.length || spec.x < 0 || spec.x >= columns.length) return null;
  const num = (v: unknown) => (isNum(v) ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
  if (spec.kind === "bar") {
    const ys = spec.ys.length ? spec.ys.slice(0, SLOTS) : [-1];
    const by = new Map<string, { label: string; values: number[]; rows: number[] }>();
    for (const r of view) {
      const label = cellText(rows[r][spec.x]) || "（空）";
      let b = by.get(label);
      if (!b) by.set(label, (b = { label, values: ys.map(() => 0), rows: [] }));
      ys.forEach((y, k) => { b!.values[k] += y < 0 ? 1 : num(rows[r][y]) || 0; });
      b.rows.push(r);
    }
    const all = [...by.values()];
    const bars = all.slice(0, MAX_BARS);
    return { kind: "bar", bars, series: ys.map((y) => (y < 0 ? "件数" : columns[y])), labelWidth: Math.max(...bars.map((b) => textWidth(b.label))) + 12,
      note: all.length > MAX_BARS ? `先頭の ${MAX_BARS} 件（他 ${all.length - MAX_BARS} 件は表で確認）` : "" };
  }
  if (spec.kind === "hist") {
    const pts = view.map((r) => [num(rows[r][spec.x]), r] as const).filter(([v]) => Number.isFinite(v));
    if (!pts.length) return null;
    let lo = Math.min(...pts.map(([v]) => v));
    let hi = Math.max(...pts.map(([v]) => v));
    if (lo === hi) { lo -= 0.5; hi += 0.5; }
    const n = Math.min(30, Math.max(5, Math.round(Math.sqrt(pts.length))));
    const width = (hi - lo) / n;
    const bins = Array.from({ length: n }, (_v, i) => ({ lo: lo + i * width, hi: lo + (i + 1) * width, rows: [] as number[] }));
    for (const [v, r] of pts) bins[Math.min(n - 1, Math.floor((v - lo) / width))].rows.push(r);
    return { kind: "hist", bins, lo, hi, note: "", labelWidth: 0 };
  }
  const time = spec.kind === "line" && typeof rows[view[0]]?.[spec.x] === "string";
  const xOf = (v: unknown) => (time ? timeOf(v) : num(v));
  const ys = spec.ys.length ? spec.ys : [-1];
  const groups: { name: string; points: Point[]; other: boolean }[] = [];
  if (spec.color >= 0 && spec.color < columns.length) {
    const counts = new Map<string, number>();
    for (const r of view) { const k = cellText(rows[r][spec.color]) || "（空）"; counts.set(k, (counts.get(k) ?? 0) + 1); }
    const cap = spec.kind === "scatter" ? SCATTER_SLOTS : SLOTS;
    const keep = [...counts].sort((a, b) => b[1] - a[1]).slice(0, cap).map(([k]) => k);
    const named = new Map(keep.map((k) => [k, { name: k, points: [] as Point[], other: false }]));
    const other = { name: "その他", points: [] as Point[], other: true };
    for (const r of view) {
      const x = xOf(rows[r][spec.x]);
      const y = ys[0] < 0 ? 1 : num(rows[r][ys[0]]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      (named.get(cellText(rows[r][spec.color]) || "（空）") ?? other).points.push({ x, y, rows: [r] });
    }
    groups.push(...named.values());
    if (other.points.length) groups.push(other);
  } else {
    for (const y of ys.slice(0, spec.kind === "scatter" ? 1 : SLOTS)) {
      const points: Point[] = [];
      for (const r of view) {
        const x = xOf(rows[r][spec.x]);
        const v = y < 0 ? 1 : num(rows[r][y]);
        if (Number.isFinite(x) && Number.isFinite(v)) points.push({ x, y: v, rows: [r] });
      }
      groups.push({ name: y < 0 ? "件数" : columns[y], points, other: false });
    }
  }
  // 折れ線: 横軸の順に並べ、同じ横軸の値は足して 1 点にする（線が縦に行き来しないように）。
  let merged = false;
  if (spec.kind === "line") for (const g of groups) {
    g.points.sort((a, b) => a.x - b.x);
    const out: Point[] = [];
    for (const p of g.points) {
      const last = out[out.length - 1];
      if (last && last.x === p.x) { last.y += p.y; last.rows.push(...p.rows); merged = true; } else out.push({ ...p, rows: [...p.rows] });
    }
    g.points = out;
  }
  const all = groups.flatMap((g) => g.points);
  const used = all.reduce((n, p) => n + p.rows.length, 0);
  if (!all.length) return null;
  let [xlo, xhi] = [Math.min(...all.map((p) => p.x)), Math.max(...all.map((p) => p.x))];
  let [ylo, yhi] = [Math.min(...all.map((p) => p.y)), Math.max(...all.map((p) => p.y))];
  if (xlo === xhi) { xlo -= 1; xhi += 1; }
  if (spec.kind === "line") ylo = Math.min(0, ylo);
  if (ylo === yhi) { ylo -= 1; yhi += 1; }
  const dropped = spec.color >= 0 || groups.length === 1 ? view.length - used : 0;
  const notes = [merged ? "同じ横軸の行は値を合計して 1 点に表示" : "", dropped > 0 ? `値のない ${dropped} 行は表示なし` : ""].filter(Boolean);
  return { kind: spec.kind, groups, time, xlo, xhi, ylo, yhi, labelWidth: 0, note: notes.join("。") };
}

/** 印ごとの [鍵, 中身]（ダッシュボードの式 style(x) に渡す。x は横軸の値、y は縦軸の値、series は系列、row は元の行の番号）。 */
export function markKeys(model: Model, columns: string[], rows: SqlValue[][], spec: ChartSpec): [string, { x: unknown; y: number; series: string; row: number | null }][] {
  if (model.kind === "bar") return model.bars.flatMap((b, i) => b.values.map((v, s) => [`b${i}.${s}`, { x: b.label, y: v, series: model.series[s], row: b.rows[0] ?? null }] as [string, { x: unknown; y: number; series: string; row: number | null }]));
  if (model.kind === "hist") return model.bins.map((b, i) => [`h${i}`, { x: `${fmtNum(b.lo)} 〜 ${fmtNum(b.hi)}`, y: b.rows.length, series: "件数", row: b.rows[0] ?? null }]);
  return model.groups.flatMap((g, s) => g.points.map((p, i) => [`c${s}.${i}`, { x: model.time ? rows[p.rows[0]]?.[spec.x] ?? null : p.x, y: p.y, series: g.name, row: p.rows[0] ?? null }] as [string, { x: unknown; y: number; series: string; row: number | null }]));
}
