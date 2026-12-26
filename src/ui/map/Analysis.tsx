// 地図の横の「分析」: クロス K 関数・共起パターン・ノックス検定・マンテル検定・時空間ホットスポット・エマージングホットスポット。
// 図・表の小さな部品（LineChart・Scatter・LiftGraph・Table・Chip・Summary）は、ダッシュボードの「空間・時空間の分析」も使う。
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { ReactNode } from "react";
import { columnRoles } from "../../map/spec";
import { EMERGING, HOTSPOT, cssColor } from "../../map/colors";
import { csvText } from "../../sql/csv";
import { HOT_LABEL, patternName } from "../../stats/hotspot";
import { ticks, fmtNum } from "../sql/chart-model";
import * as ms from "./state";
import * as an from "./analysis";
import { addToNote } from "../sql/Side";
import * as sql from "../sql/state";
import { S } from "../../core/data.js";
import { levelOf } from "../../core/classification";
import { hexColor } from "../../icons/picker";
import { sourceNote, svgFigure, tableFigure, type FigureText, type LegendItem } from "../../export/figure";
import { pptxMaker } from "../../export/parts";
import type { DeckText } from "../../export/pptx";
import { opaque } from "../../map/colors";
import { fileStamp, safeName, saveBlob, saveCanvas, saveCsv, type Source } from "../../export/save";
import { LIFT_SIZE, giDeck, kDeck, knoxTable, knoxTone, liftLayout, liftScene, mantelDeck } from "./analysis-figures";
import type PptxGenJS from "pptxgenjs";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Bar, Check, CommitInput, FieldRow, Note, Notice } from "@/components/app";
import { DownloadIcon, NotebookPenIcon, PlayIcon, XIcon } from "lucide-react";
import { CHART } from "../sql/parts";

const fmt = (n: number) => n.toLocaleString("ja-JP");
const fixed = (v: number, d = 3) => (Number.isFinite(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "—");
const pText = (p: number | null) => (p === null ? "—" : p < 0.001 ? "< 0.001" : fixed(p, 3));
const meters = (m: number) => (m >= 1000 ? `${fixed(m / 1000, 2)} km` : `${fixed(m, 0)} m`);

// ---- グラフ -------------------------------------------------------------------------------------

/** 分析の図の箱（結果のグラフと同じ見た目で、高さは中身に合わせる）。 */
const AN_CHART = cn(CHART.box, "anChart min-h-0 flex-none");

interface Line { ys: number[]; color: string; label: string; dash?: boolean }

/** 折れ線（包絡線の帯と、目安の横線つき）。マウスを乗せると値。 */
export function LineChart({ xs, lines, band, guides = [], xFmt = fmtNum, yName, xName, dots }: {
  xs: number[]; lines: Line[]; band?: { lo: number[]; hi: number[]; label: string }; guides?: { y: number; label: string }[];
  xFmt?: (v: number) => string; yName: string; xName: string; dots?: string[];
}) {
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const W = 400, H = 210, m = { l: 46, r: 10, t: 10, b: 30 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const vals = [...lines.flatMap((l) => l.ys), ...(band ? [...band.lo, ...band.hi] : []), ...guides.map((g) => g.y), 0].filter(Number.isFinite);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi === lo) [lo, hi] = [lo - 1, hi + 1];
  const pad = (hi - lo) * 0.06;
  lo -= pad;
  hi += pad;
  const x0 = xs[0], x1 = xs[xs.length - 1];
  const sx = (v: number) => m.l + (x1 > x0 ? ((v - x0) / (x1 - x0)) * pw : pw / 2);
  const sy = (v: number) => m.t + ph - ((v - lo) / (hi - lo)) * ph;
  const path = (ys: number[]) => {
    let d = "";
    let pen = false;
    ys.forEach((y, i) => {
      if (!Number.isFinite(y)) { pen = false; return; }
      d += `${pen ? "L" : "M"}${sx(xs[i]).toFixed(1)},${sy(y).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  let area = "";
  if (band) {
    const ok = xs.map((_x, i) => Number.isFinite(band.lo[i]) && Number.isFinite(band.hi[i]));
    const top = xs.map((x, i) => (ok[i] ? `${sx(x).toFixed(1)},${sy(band.hi[i]).toFixed(1)}` : "")).filter(Boolean);
    const bottom = xs.map((x, i) => (ok[i] ? `${sx(x).toFixed(1)},${sy(band.lo[i]).toFixed(1)}` : "")).filter(Boolean).reverse();
    if (top.length > 1) area = `M${top.join("L")}L${bottom.join("L")}Z`;
  }
  const tx = ticks(x0, x1, 5), ty = ticks(lo, hi, 4);
  const move = (e: ReactMouseEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    xs.forEach((x, i) => { if (Math.abs(sx(x) - px) < Math.abs(sx(xs[best]) - px)) best = i; });
    setHover(best);
  };
  return (
    <div className={AN_CHART} onMouseLeave={() => setHover(null)}>
      <div className={CHART.legend}>
        {lines.map((l) => <span key={l.label} className="inline-flex items-center gap-1"><i className={CHART.swatch} style={{ background: l.color }} />{l.label}</span>)}
        {band ? <span className="inline-flex items-center gap-1"><i className={cn(CHART.swatch, "bg-muted-foreground/30")} />{band.label}</span> : null}
      </div>
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${yName}（横は ${xName}）`} onMouseMove={move}>
        {ty.map((v) => <g key={`y${v}`}><line className={CHART.grid} x1={m.l} x2={m.l + pw} y1={sy(v)} y2={sy(v)} /><text className={CHART.tick} x={m.l - 5} y={sy(v) + 4} textAnchor="end">{fmtNum(v)}</text></g>)}
        {tx.map((v) => <text key={`x${v}`} className={CHART.tick} x={sx(v)} y={m.t + ph + 16} textAnchor="middle">{xFmt(v)}</text>)}
        {area ? <path d={area} className={CHART.envelope} /> : null}
        {lo < 0 && hi > 0 ? <line className={CHART.axis} x1={m.l} x2={m.l + pw} y1={sy(0)} y2={sy(0)} /> : null}
        {guides.map((g) => <g key={g.label + g.y}><line className={CHART.guide} x1={m.l} x2={m.l + pw} y1={sy(g.y)} y2={sy(g.y)} /><text className={CHART.tick} x={m.l + pw - 2} y={sy(g.y) - 3} textAnchor="end">{g.label}</text></g>)}
        {lines.map((l) => <path key={l.label} d={path(l.ys)} className={CHART.line} style={{ stroke: l.color, strokeDasharray: l.dash ? "4 3" : undefined }} />)}
        {dots ? lines[0].ys.map((y, i) => (Number.isFinite(y) ? <circle key={i} cx={sx(xs[i])} cy={sy(y)} r={4} className={CHART.dot} style={{ fill: dots[i] }} /> : null)) : null}
        {hover !== null ? <line className={CHART.cross} x1={sx(xs[hover])} x2={sx(xs[hover])} y1={m.t} y2={m.t + ph} /> : null}
      </svg>
      <div className="axisNames px-1.5 pb-0.5 text-[11px] text-muted-foreground">横: {xName}・縦: {yName}</div>
      {hover !== null ? (
        <div className={CHART.tip} style={{ left: `${Math.min(70, (sx(xs[hover]) / W) * 100)}%`, top: "28px" }}>
          <div><span className="text-muted-foreground">{xName}</span> {xFmt(xs[hover])}</div>
          {lines.map((l) => <div key={l.label}><span className="text-muted-foreground">{l.label}</span> {fixed(l.ys[hover], 3)}</div>)}
          {band ? <div><span className="text-muted-foreground">包絡線</span> {fixed(band.lo[hover], 3)} 〜 {fixed(band.hi[hover], 3)}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** 散布図（マンテル検定の距離どうし）。 */
export function Scatter({ pts, xName, yName }: { pts: [number, number][]; xName: string; yName: string }) {
  const W = 400, H = 210, m = { l: 46, r: 10, t: 10, b: 30 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const xmax = Math.max(1e-9, ...pts.map((p) => p[0])), ymax = Math.max(1e-9, ...pts.map((p) => p[1]));
  const sx = (v: number) => m.l + (v / xmax) * pw, sy = (v: number) => m.t + ph - (v / ymax) * ph;
  const color = cssColor("--s1");
  return (
    <div className={AN_CHART}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${yName}と${xName}の散布図`}>
        {ticks(0, ymax, 4).map((v) => <g key={`y${v}`}><line className={CHART.grid} x1={m.l} x2={m.l + pw} y1={sy(v)} y2={sy(v)} /><text className={CHART.tick} x={m.l - 5} y={sy(v) + 4} textAnchor="end">{fmtNum(v)}</text></g>)}
        {ticks(0, xmax, 5).map((v) => <text key={`x${v}`} className={CHART.tick} x={sx(v)} y={m.t + ph + 16} textAnchor="middle">{fmtNum(v)}</text>)}
        {pts.map(([x, y], i) => <circle key={i} cx={sx(x)} cy={sy(y)} r={2} style={{ fill: color, opacity: 0.35 }} />)}
      </svg>
      <div className="axisNames px-1.5 pb-0.5 text-[11px] text-muted-foreground">横: {xName}・縦: {yName}</div>
    </div>
  );
}

/** 種類どうしのつながり（リフト）の小さな図: 円に並べ、線の太さがリフト。 */
export function LiftGraph({ names, counts, edges }: { names: string[]; counts: number[]; edges: [number, number, number][] }) {
  if (!edges.length) return <Note>リフトが 1 を超える 2 種類の組なし</Note>;
  const lay = liftLayout(counts, edges);
  return (
    <div className={AN_CHART}>
      <svg viewBox={`0 0 ${LIFT_SIZE.w} ${LIFT_SIZE.h}`} width="100%" role="img" aria-label="種類どうしのリフトの図">
        {lay.edges.map((e) => (
          <g key={`${e.a}-${e.b}`}><line x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} className="edge stroke-(--s1) opacity-55" style={{ strokeWidth: e.width }}><title>{`${names[e.a]} と ${names[e.b]}: リフト ${fixed(e.lift, 2)}`}</title></line>
            <text className={CHART.tick} x={(e.x1 + e.x2) / 2} y={(e.y1 + e.y2) / 2 - 3} textAnchor="middle">{fixed(e.lift, 2)}</text></g>
        ))}
        {lay.nodes.map((n) => (
          <g key={n.n}><circle cx={n.x} cy={n.y} r={n.r} className="node fill-(--s1) stroke-surface stroke-2"><title>{`${names[n.n]}: ${fmt(counts[n.n])} のまとまり`}</title></circle>
            <text className={CHART.cat} x={n.x} y={n.labelY} textAnchor="middle">{names[n.n]}</text></g>
        ))}
      </svg>
    </div>
  );
}

// ---- 入力 ---------------------------------------------------------------------------------------

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <FieldRow as="label" label={label} title={hint} labelWidth="6.5rem">{children}</FieldRow>;
}

/** 数（入れ終えたときに、下限より小さい・数でない値は捨てる）。 */
function Num({ value, onChange, min = 0, step = "any", width }: { value: number; onChange: (v: number) => void; min?: number; step?: string; width?: string }) {
  return <CommitInput type="number" min={min} step={step} className="h-7 w-24 text-xs" style={width ? { width } : undefined} value={value}
    onCommit={(t) => { const v = Number(t); if (t.trim() !== "" && Number.isFinite(v) && v >= min) onChange(v); }} />;
}

/** 文字（入れ終えたときに）。 */
function Text({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <CommitInput className="h-7 w-40 text-xs" value={value} onCommit={onChange} />;
}

function Select({ value, onChange, options, empty }: { value: string; onChange: (v: string) => void; options: [string, string][]; empty?: string }) {
  return (
    <NativeSelect size="sm" containerClassName="w-full" value={value} onChange={(e) => onChange(e.target.value)}>
      {empty !== undefined ? <NativeSelectOption value="">{empty}</NativeSelectOption> : null}
      {value && !options.some(([v]) => v === value) ? <NativeSelectOption value={value}>{value}（一覧になし）</NativeSelectOption> : null}
      {options.map(([v, t]) => <NativeSelectOption key={v} value={v}>{t}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/** 決まった値から選ぶ（数）。 */
function Pick({ value, onChange, options, full }: { value: number | string; onChange: (v: string) => void; options: [number | string, string][]; full?: boolean }) {
  return (
    <NativeSelect size="sm" containerClassName={full ? "w-full" : undefined} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(([v, t]) => <NativeSelectOption key={v} value={v}>{t}</NativeSelectOption>)}
    </NativeSelect>
  );
}

const SIZES: [number, string][] = [[2, "2 種類まで"], [3, "3 種類まで"], [4, "4 種類まで"]];

function Form() {
  const p = an.params.value;
  const set = an.setParams;
  const sources = an.sourceLayers();
  const layer = an.layerByName(p.layer) ?? null;
  const roles = useMemo(() => (layer ? columnRoles(layer.data.columns, layer.data.rows) : null), [layer?.data]);
  const textCols = roles ? [...roles.text, ...roles.num.filter((c) => !roles.lon.includes(c) && !roles.lat.includes(c))] : [];
  const numCols = roles ? roles.num.filter((c) => !roles.lon.includes(c) && !roles.lat.includes(c)) : [];
  const kinds = layer && p.typeCol ? an.valuesOf(layer, p.typeCol, 60) : [];
  const k = p.kind;
  const usesType = k === "k" || k === "coloc" || k === "items";
  const usesSim = k === "k" || k === "coloc" || k === "knox" || k === "mantel";
  return (
    <div className="anForm flex flex-col gap-1">
      <Field label="分析">
        <Pick full value={k} onChange={(v) => set({ kind: v as an.AnKind })} options={an.AN_ORDER.map((x) => [x, an.AN_LABEL[x]])} />
      </Field>
      <Note className="mb-1">{an.AN_HINT[k]}</Note>
      <Field label="レイヤー">
        <Select value={p.layer} onChange={(v) => set({ layer: v, typeCol: "", a: "", b: "", groupCol: "", weight: "" })} options={sources.map((l) => [l.spec.name, `${l.spec.name}（${fmt(l.data.rows.length)} 行）`])} empty="（選択）" />
      </Field>
      {layer && !layer.spec.time && (k === "knox" || k === "mantel" || k === "hotspot" || k === "emerging") ? <div className="err text-xs text-destructive">このレイヤーに時刻の列なし（レイヤーの設定で選択）</div> : null}
      {usesType && layer ? (
        <>
          {k === "items" ? <Field label="まとまりの列" hint="同じ値の行で 1 つのまとまり（画像の ID・地域・日など）"><Select value={p.groupCol} onChange={(v) => set({ groupCol: v })} options={[...(roles?.time ?? []).map((c) => [`${an.DAY_PREFIX}${c}`, `${c} の日`] as [string, string]), ...textCols.map((c) => [c, c] as [string, string])]} empty="（選択）" /></Field> : null}
          <Field label="種類の列"><Select value={p.typeCol} onChange={(v) => set({ typeCol: v, a: "", b: "" })} options={textCols.map((c) => [c, c])} empty={k === "k" ? "（なし: すべての行が A）" : "（選択）"} /></Field>
        </>
      ) : null}
      {k === "k" && layer ? (
        <>
          {p.typeCol ? <Field label="A"><Select value={p.a} onChange={(v) => set({ a: v, b: p.b === `v:${v}` ? "" : p.b })} options={kinds.map(([v, n]) => [v, `${v}（${fmt(n)}）`])} empty="（すべての行）" /></Field> : null}
          <Field label="B" hint="A のまわりの B を計数。なしなら A どうし（1 種類の K 関数）">
            <Select value={p.b} onChange={(v) => set({ b: v })} empty="（なし: A どうし）" options={[
              ...kinds.filter(([v]) => v !== p.a).map(([v, n]) => [`v:${v}`, `${v}（${fmt(n)}）`] as [string, string]),
              ...sources.filter((l) => l.spec.name !== p.layer).map((l) => [`l:${l.spec.name}`, `レイヤー「${l.spec.name}」のすべての行`] as [string, string]),
            ]} />
          </Field>
          <Field label="最大の距離" hint="0 は自動（範囲の短い辺の 1/4）"><Num value={p.rmax} onChange={(v) => set({ rmax: v })} /> m（0 は自動）</Field>
        </>
      ) : null}
      {k === "coloc" ? (
        <>
          <Field label="近さ"><Num value={p.dist} min={0.001} onChange={(v) => set({ dist: v })} /> m 以内</Field>
          <Field label="時間差" hint="0 は時間の考慮なし"><Num value={p.dtDays} onChange={(v) => set({ dtDays: v })} /> 日以内（0 は考慮なし）</Field>
          <Field label="参加指数の下限"><Num value={p.minPI} step="0.05" onChange={(v) => set({ minPI: Math.min(1, v) })} /></Field>
          <Field label="組の大きさ"><Pick value={p.maxSize} onChange={(v) => set({ maxSize: Number(v) })} options={SIZES} /></Field>
        </>
      ) : null}
      {k === "items" ? (
        <>
          <Field label="支持度の下限" hint="その組が出るまとまりの割合"><Num value={p.minSupport} step="0.01" onChange={(v) => set({ minSupport: Math.min(1, v) })} /></Field>
          <Field label="確信度の下限" hint="A のあるまとまりのうち B もある割合"><Num value={p.minConfidence} step="0.05" onChange={(v) => set({ minConfidence: Math.min(1, v) })} /></Field>
          <Field label="組の大きさ"><Pick value={p.maxSize} onChange={(v) => set({ maxSize: Number(v) })} options={SIZES} /></Field>
        </>
      ) : null}
      {k === "knox" ? (
        <>
          <Field label="場所の近さ" hint="カンマ区切りで複数指定"><Text value={p.dsList} onChange={(v) => set({ dsList: v })} /> m</Field>
          <Field label="時間の近さ" hint="カンマ区切りで複数指定"><Text value={p.dtList} onChange={(v) => set({ dtList: v })} /> 日</Field>
        </>
      ) : null}
      {k === "mantel" ? <Field label="点の上限" hint="超えた分は抜き出して計算（多いほど計算時間が増加）"><Num value={p.maxN} min={10} step="100" onChange={(v) => set({ maxN: v })} /></Field> : null}
      {k === "hotspot" || k === "emerging" ? (
        <>
          <Field label="格子">
            <Pick value={p.shape} onChange={(v) => set({ shape: v as "hex" | "square" })} options={[["hex", "六角形"], ["square", "四角"]]} />
            <Num value={p.cellKm} min={0.001} onChange={(v) => set({ cellKm: v })} width="5em" /> km
          </Field>
          <Field label="時間の幅">
            <Num value={p.step} min={0.001} onChange={(v) => set({ step: v })} width="5em" />
            <Pick value={p.stepUnit} onChange={(v) => set({ stepUnit: v as "hour" | "day" })} options={[["hour", "時間"], ["day", "日"]]} />
          </Field>
          <Field label="場所の近さ" hint="まわりは、中心どうしがこの距離以内の格子。0 は隣の格子"><Num value={p.nearKm} onChange={(v) => set({ nearKm: v })} width="5em" /> km（0 は隣）</Field>
          <Field label="時間の近さ" hint="まわりに入れる、前の時間の幅の数"><Num value={p.back} step="1" onChange={(v) => set({ back: Math.floor(v) })} width="4em" /> 個前まで</Field>
          <Field label="数える値"><Select value={p.weight} onChange={(v) => set({ weight: v })} options={numCols.map((c) => [c, `${c} の合計`])} empty="（点の数）" /></Field>
        </>
      ) : null}
      {k !== "items" ? <Field label="範囲" hint="範囲の外の点は対象外"><Select value={p.area} onChange={(v) => set({ area: v })} options={an.areaLayers().map((l) => [l.spec.name, `面のレイヤー「${l.spec.name}」`])} empty="点を囲む凸包" /></Field> : null}
      {ms.timeWindow.value ? <Check className="text-xs" checked={p.onlyWindow} onChange={(v) => set({ onlyWindow: v })}>時間の帯で選択した期間のみ</Check> : null}
      {usesSim ? (
        <Field label="入れ替えの回数" hint="多いほど p 値の精度が向上（計算時間も増加）">
          <Pick value={p.nsim} onChange={(v) => set({ nsim: Number(v) })} options={[[19, "19 回"], [99, "99 回"], [999, "999 回"]]} />
          <span className="text-muted-foreground">乱数のシード</span> <Num value={p.seed} min={1} step="1" width="5em" onChange={(v) => set({ seed: Math.floor(v) })} />
        </Field>
      ) : null}
      <Bar className="mt-1.5">
        <Button size="sm" className="primary" disabled={an.running.value || !layer} onClick={() => void an.run()}><PlayIcon />実行</Button>
        {an.running.value ? <Button variant="outline" size="sm" onClick={() => an.cancel()}><XIcon />取消</Button> : null}
        {an.running.value ? <span className="progress h-1.5 flex-1 overflow-hidden rounded-full bg-muted"><i className="block h-full bg-primary transition-[width]" style={{ width: `${Math.round(an.progress.value * 100)}%` }} /></span> : null}
      </Bar>
      {an.error.value ? <div className="err text-xs text-destructive">{an.error.value}</div> : null}
    </div>
  );
}

// ---- 答え ---------------------------------------------------------------------------------------

export const TABLE_BOX = "anTable max-h-[280px] overflow-auto rounded-md border bg-surface";
export const TABLE = "w-full border-collapse text-xs [&_td]:border-b [&_td]:border-border/60 [&_td]:px-1.5 [&_td]:py-0.5 [&_td]:tabular-nums [&_th]:sticky [&_th]:top-0 [&_th]:border-b [&_th]:bg-muted [&_th]:px-1.5 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold [&_th]:whitespace-nowrap";

export function Table({ head, rows, onRow, active }: { head: string[]; rows: ReactNode[][]; onRow?: (i: number) => void; active?: number | null }) {
  return (
    <div className={TABLE_BOX}>
      <table className={TABLE}>
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className={cn(onRow && "click cursor-pointer hover:bg-muted/60", active === i && "on bg-accent hover:bg-accent")} onClick={onRow ? () => onRow(i) : undefined}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** 表の中の色の見本と名前。 */
export function Chip({ color, children }: { color: string; children: ReactNode }) {
  return <span className="chip inline-flex items-center gap-1"><i className={CHART.swatch} style={{ background: color }} />{children}</span>;
}

/** 答えのまとめ（箇条書き）。 */
export function Summary({ children }: { children: ReactNode }) {
  return <ul className="anSum list-disc space-y-0.5 pl-4.5 text-[13px]">{children}</ul>;
}

/** 図と表の文字（題・層と条件・凡例・出どころ）。 */
function figText(title: string, legend?: LegendItem[], axes = ""): FigureText {
  const r = an.result.value!;
  return { title, subtitle: [`${r.params.layer}: ${r.note}`, axes].filter(Boolean).join("・"), legend, note: sourceNote(S.fileName), level: levelOf(r.used) };
}

/** 分析の答えの出どころ。 */
const source = (count?: number): Source => ({ what: "web-stats", used: an.result.peek()!.used, count });

interface CsvSpec { label?: string; name: string; head: string[]; rows: () => unknown[][] }

/** 図の保存（PNG・PowerPoint）と表の CSV のボタン。svg は図の入った箱（その中の svg を画像にする）。 */
function Saves({ title, legend, axes, svg, png, deck, csv = [] }: {
  title: string; legend?: LegendItem[]; axes?: string;
  svg?: { current: HTMLElement | null }; png?: (t: FigureText) => HTMLCanvasElement;
  deck?: (make: Awaited<ReturnType<typeof pptxMaker>>, t: DeckText) => PptxGenJS; csv?: CsvSpec[];
}) {
  const toPng = async () => {
    const t = figText(title, legend, axes);
    const el = svg?.current?.querySelector("svg");
    const c = png ? png(t) : el ? await svgFigure(el, t) : null;
    if (c) await saveCanvas(`${safeName(title)}_${fileStamp()}.png`, c, source());
  };
  const toPptx = async () => {
    const t = figText(title, legend, axes);
    const make = await pptxMaker();
    const bytes = await make.pptxBytes(deck!(make, { title: t.title, subtitle: t.subtitle, note: t.note, level: t.level }));
    saveBlob(`${safeName(title)}_${fileStamp()}.pptx`, new Blob([bytes as BlobPart], { type: make.PPTX_TYPE }), source());
  };
  return (
    <Bar className="anSave gap-1">
      {svg || png ? <Button variant="outline" size="xs" title="題と凡例付きの画像" onClick={() => void toPng()}><DownloadIcon />PNG で保存</Button> : null}
      {deck ? <Button variant="outline" size="xs" title="PowerPoint の 1 枚" onClick={() => void toPptx()}>PowerPoint で保存</Button> : null}
      {csv.map((c) => <Button key={c.name} variant="outline" size="xs" onClick={() => { const rows = c.rows(); saveCsv(`${safeName(c.name)}_${fileStamp()}.csv`, csvText(c.head, rows), source(rows.length)); }}><DownloadIcon />{c.label ?? "CSV で保存"}</Button>)}
    </Bar>
  );
}

function KView({ v }: { v: Extract<an.AnValue, { kind: "k" }> }) {
  const { k } = v;
  const b = v.bLabel || v.aLabel;
  const span = (r: [number, number]) => (r[0] === r[1] ? meters(r[0]) : `${meters(r[0])}〜${meters(r[1])}`);
  const km = k.r[k.r.length - 1] >= 5000;
  const fig = useRef<HTMLDivElement>(null);
  const bandLabel = `包絡線（${v.bLabel ? "種類の入れ替え" : "一様に配置した点"} ${fmt(k.nsim)} 回）`;
  const title = `${an.AN_LABEL.k}: ${v.aLabel}${v.bLabel ? ` と ${v.bLabel}` : ""}`;
  return (
    <>
      <Summary>
        {k.above.map((r) => <li key={`a${r[0]}`}><b>{span(r)}</b> で、{v.aLabel} のまわりに {b} が偶然より<b>多数</b>（集中）</li>)}
        {k.below.map((r) => <li key={`b${r[0]}`}><b>{span(r)}</b> で、{v.aLabel} のまわりに {b} が偶然より<b>少数</b>（分散）</li>)}
        {!k.above.length && !k.below.length ? <li>どの距離でも包絡線の中（偶然との区別不可）</li> : null}
      </Summary>
      <div ref={fig}><LineChart xs={k.r} xName={km ? "距離（km）" : "距離（m）"} yName="L(r) − r（m）" xFmt={km ? (x) => fmtNum(x / 1000) : fmtNum} lines={[{ ys: k.l, color: cssColor("--s1"), label: "L(r) − r（観測）" }]}
        band={k.nsim ? { lo: k.lo, hi: k.hi, label: bandLabel } : undefined} /></div>
      <Note>0 より上はその距離で偶然より多数、下は少数。包絡線の外が有意（各距離で {k.nsim ? fixed(2 / (k.nsim + 1) * 100, 1) : "—"}% 水準）。端の補正: 境界から r より内側の点のみを中心に計算</Note>
      <Saves title={title} svg={fig} axes={`横: ${km ? "距離（km）" : "距離（m）"}・縦: L(r) − r（m）`}
        legend={[{ label: "L(r) − r（観測）", color: cssColor("--s1") }, ...(k.nsim ? [{ label: bandLabel, color: opaque(cssColor("--muted-foreground"), cssColor("--surface"), 0.3) }] : [])]}
        deck={(make, t) => make.chartDeck(kDeck(k, { line: hexColor("var(--s1)"), band: hexColor("var(--muted-foreground)") }), t)}
        csv={[{ name: "K関数", head: ["距離_m", "K", "L-r", "包絡線_下", "包絡線_上"], rows: () => k.r.map((r, i) => [r, k.k[i], k.l[i], k.lo[i], k.hi[i]]) }]} />
    </>
  );
}

/** ノックス検定のますの色（knoxTone の段: 期待より多く p ≤ 0.1・0.05・0.01）。 */
export const KNOX_TONE = ["", "s1 bg-destructive/10", "s2 bg-destructive/25", "s3 bg-destructive/40"];

function KnoxView({ v }: { v: Extract<an.AnValue, { kind: "knox" }> }) {
  const { knox } = v;
  const ds = [...new Set(knox.cells.map((c) => c.ds))], dt = [...new Set(knox.cells.map((c) => c.dt))];
  const cell = (a: number, b: number) => knox.cells.find((c) => c.ds === a && c.dt === b)!;
  const tone = (c: { p: number; ratio: number }) => KNOX_TONE[knoxTone(c) ?? 0] ?? "";
  const best = [...knox.cells].sort((a, b) => a.p - b.p || b.ratio - a.ratio)[0];
  return (
    <>
      <Summary>
        <li>点 {fmt(knox.n)}・組 {fmt(knox.pairs)}・時刻の入れ替え {fmt(knox.nsim)} 回</li>
        {best && best.p <= 0.05 && best.ratio > 1 ? <li><b>{meters(best.ds)} 以内・{fixed(best.dt / 86400000, 2)} 日以内</b>の組が期待の {fixed(best.ratio, 2)} 倍（p = {pText(best.p)}）。近い場所・近い時期に<b>続けて発生</b></li> : <li>近い場所・近い時期の組は、偶然との区別不可</li>}
      </Summary>
      <div className={cn(TABLE_BOX, "knox")}>
        <table className={cn(TABLE, "[&_td]:text-center [&_td]:align-top [&_td]:whitespace-nowrap [&_tbody_th]:static [&_tbody_th]:font-normal")}>
          <thead><tr><th>場所 ＼ 時間</th>{dt.map((b) => <th key={b}>{fixed(b / 86400000, 2)} 日以内</th>)}</tr></thead>
          <tbody>{ds.map((a) => <tr key={a}><th>{meters(a)} 以内</th>{dt.map((b) => {
            const c = cell(a, b);
            return <td key={b} className={tone(c)} title={`観測 ${fmt(c.observed)}・期待 ${fixed(c.expected, 2)}`}><b className="block">{fixed(c.ratio, 2)} 倍</b><span className="note block text-[11px] text-muted-foreground">{fmt(c.observed)} / {fixed(c.expected, 1)}</span><span className="note block text-[11px] text-muted-foreground">p {pText(c.p)}</span></td>;
          })}</tr>)}</tbody>
        </table>
      </div>
      <Note>各ますは「観測 / 期待」と比。色は、期待より多く p ≤ 0.1・0.05・0.01 ほど濃い色</Note>
      <Saves title={an.AN_LABEL.knox}
        png={(t) => { const tb = knoxTable(knox); return tableFigure({ ...tb, rowHead: true }, { ...t, note: [t.note, "比・観測 / 期待・p。色は期待より多く p ≤ 0.1・0.05・0.01"].join("。") }); }}
        deck={(make, t) => { const tb = knoxTable(knox); return make.tableDeck(tb.head, tb.rows, { ...t, note: [t.note, "比・観測 / 期待・p。色は期待より多く p ≤ 0.1・0.05・0.01"].join("。") }, tb.fill); }}
        csv={[{ name: "ノックス検定", head: ["場所の近さ_m", "時間の近さ_日", "観測", "期待", "比", "p"], rows: () => knox.cells.map((c) => [c.ds, c.dt / 86400000, c.observed, c.expected, c.ratio, c.p]) }]} />
    </>
  );
}

function MantelView({ v }: { v: Extract<an.AnValue, { kind: "mantel" }> }) {
  const m = v.mantel;
  const fig = useRef<HTMLDivElement>(null);
  return (
    <>
      <Summary>
        <li>相関 r = <b>{fixed(m.r, 3)}</b>、p = <b>{pText(m.p)}</b>（時刻の入れ替え {fmt(m.nsim)} 回、点 {fmt(m.n)}）</li>
        <li>{m.p <= 0.05 && m.r > 0 ? "近い場所どうしは近い時期に発生（正の相関が有意）" : "場所の離れ方と時間の離れ方に、偶然を超える相関なし"}</li>
      </Summary>
      <div ref={fig}><Scatter pts={m.sample} xName="場所の距離（km）" yName="時間の差（日）" /></div>
      <Note>散布図は組から {fmt(m.sample.length)} 組を抜き出したもの。p は相関が観測以上になる割合（片側）</Note>
      <Saves title={`${an.AN_LABEL.mantel}（r = ${fixed(m.r, 3)}・p = ${pText(m.p)}）`} svg={fig} axes="横: 場所の距離（km）・縦: 時間の差（日）"
        deck={(make, t) => make.chartDeck(mantelDeck(m, hexColor("var(--s1)")), t)}
        csv={[{ name: "マンテル検定の組", head: ["場所の距離_km", "時間の差_日"], rows: () => m.sample }]} />
    </>
  );
}

function HotView({ v }: { v: Extract<an.AnValue, { kind: "hotspot" | "emerging" }> }) {
  const { cube, emerging: e } = v;
  const pick = an.picked.value;
  const levels = [3, 2, 1, -1, -2, -3];
  const lastCount = (lv: number) => { let n = 0; for (let l = 0; l < cube.L; l++) if (cube.level[l * cube.T + cube.T - 1] === lv) n++; return n; };
  const allCount = (lv: number) => cube.level.reduce((n, x) => n + (x === lv ? 1 : 0), 0);
  const fig = useRef<HTMLDivElement>(null);
  const layer = ms.layers.value.find((l) => l.id === v.layerId);
  const cellsButton = layer ? <Button variant="outline" size="xs" title="地図のレイヤーの行（格子・時間ごとの値と判定。形状は WKT）" onClick={() => ms.layerCsv(layer)}><DownloadIcon />格子ごと（CSV）</Button> : null;
  if (!e) {
    return (
      <>
        <Summary><li>格子 {fmt(cube.L)}・時間 {fmt(cube.T)} 区切り（箱 {fmt(cube.L * cube.T)}）・まわりの格子 平均 {fixed(cube.neighbors, 1)}（自分を入れる）</li></Summary>
        <Table head={["判定", "最後の区切り", "すべての箱"]} rows={levels.map((lv) => [<Chip color={HOTSPOT[lv]}>{HOT_LABEL[lv]}</Chip>, fmt(lastCount(lv)), fmt(allCount(lv))])} />
        <Note>地図のレイヤー「時空間ホットスポット」の時間の帯は、最後の区切りに設定済み。帯を動かすか「再生」で推移を確認。有意は FDR で補正した Gi*</Note>
        <Bar className="anSave gap-1">
          <Button variant="outline" size="xs" onClick={() => { ms.timeWindow.value = [cube.starts[cube.T - 1], cube.starts[cube.T - 1] + v.stepMs - 1]; }}>最後の区切りを表示</Button>
          <Button variant="outline" size="xs" onClick={() => saveCsv(`${an.AN_LABEL.hotspot}_${fileStamp()}.csv`, csvText(["判定", "段", "最後の区切り", "すべての箱"], levels.map((lv) => [HOT_LABEL[lv], lv, lastCount(lv), allCount(lv)])), source(levels.length))}><DownloadIcon />CSV で保存</Button>
          {cellsButton}
        </Bar>
      </>
    );
  }
  const counts = new Map<string, number>();
  e.pattern.forEach((p, l) => { const n = patternName(p, e.hot[l]); counts.set(n, (counts.get(n) ?? 0) + 1); });
  const colors = new Map(EMERGING);
  const series = pick !== null && pick < cube.L ? Array.from(cube.z.subarray(pick * cube.T, (pick + 1) * cube.T)) : null;
  return (
    <>
      <Summary><li>格子 {fmt(cube.L)}・時間 {fmt(cube.T)} 区切り。傾向は Gi* の z の並びに Mann-Kendall（95%）、ホット・コールドは 90%（FDR で補正）</li></Summary>
      <Table head={["種類", "格子の数"]} rows={EMERGING.filter(([n]) => counts.has(n)).map(([n]) => [<Chip color={colors.get(n)!}>{n}</Chip>, fmt(counts.get(n)!)])} />
      <Bar className="anSave gap-1">
        <Button variant="outline" size="xs" onClick={() => saveCsv(`${an.AN_LABEL.emerging}_${fileStamp()}.csv`, csvText(["種類", "格子の数"], EMERGING.filter(([n]) => counts.has(n)).map(([n]) => [n, counts.get(n)!])), source(counts.size))}><DownloadIcon />CSV で保存</Button>
        {cellsButton}
      </Bar>
      {series ? (
        <>
          <h4 className="mt-1 text-[13px] font-semibold">格子 {pick! + 1}: {patternName(e.pattern[pick!], e.hot[pick!])}（傾向の z {fixed(e.trendZ[pick!], 2)}・p {pText(e.trendP[pick!])}）</h4>
          <div ref={fig}><LineChart xs={cube.starts} xName="時間" yName="Gi* の z" xFmt={(t) => an.timeText(t).slice(5, 10)}
            lines={[{ ys: series, color: cssColor("--foreground"), label: "Gi* の z" }]} dots={Array.from(cube.level.subarray(pick! * cube.T, (pick! + 1) * cube.T), (lv) => HOTSPOT[lv])}
            guides={[{ y: 1.645, label: "" }, { y: 1.96, label: "" }, { y: -1.645, label: "" }, { y: -1.96, label: "" }]} /></div>
          <Note>点の色はその時間の判定（FDR で補正したあと）。破線は補正前の 90%・95% の目安（±1.645・±1.96）</Note>
          <Saves title={`格子 ${pick! + 1} の Gi* の z（${patternName(e.pattern[pick!], e.hot[pick!])}）`} svg={fig} axes="横: 時間・縦: Gi* の z"
            legend={[3, 2, 1, 0, -1, -2, -3].filter((lv) => cube.level.subarray(pick! * cube.T, (pick! + 1) * cube.T).includes(lv)).map((lv) => ({ label: HOT_LABEL[lv], color: HOTSPOT[lv], icon: { shape: "circle" as const } }))}
            deck={(make, t) => make.chartDeck(giDeck(cube.starts, series, v.stepMs, hexColor("var(--foreground)")), t)}
            csv={[{ name: `格子${pick! + 1}_Gi`, head: ["時間", "点の数", "Gi* の z", "p 値", "判定"], rows: () => Array.from({ length: cube.T }, (_x, t) => { const b = pick! * cube.T + t; return [an.timeText(cube.starts[t]), cube.count[b], cube.z[b], cube.p[b], HOT_LABEL[cube.level[b]]]; }) }]} />
        </>
      ) : <Note>地図の格子をクリックで、その場所の Gi* の時系列を表示</Note>}
    </>
  );
}

function CoView({ v }: { v: Extract<an.AnValue, { kind: "coloc" }> }) {
  const { co, names } = v;
  const shown = an.shownPattern.value;
  return (
    <>
      <Summary>
        <li>点 {fmt(co.n)}・{co.patterns.length ? `${fmt(co.patterns.length)} 組が参加指数の下限を超過` : "参加指数の下限を超えた組なし"}{co.nsim ? `・種類の入れ替え ${fmt(co.nsim)} 回` : ""}</li>
        {co.note ? <li>{co.note}</li> : null}
      </Summary>
      {co.patterns.length ? <Table head={["組", "参加指数", "参加率", "例", "p"]} active={shown}
        onRow={(i) => an.showPattern(i)}
        rows={co.patterns.slice(0, 300).map((p) => [p.types.map((t) => names[t]).join(" + "), fixed(p.pi, 3), p.pr.map((x) => fixed(x, 2)).join("・"), fmt(p.instances), pText(p.p)])} /> : null}
      <Note>参加指数 = 組の種類ごとの「例に入る点の割合」（参加率）の最小値。行をクリックで、その組の例を地図に線で表示</Note>
      {co.patterns.length ? <Saves title={an.AN_LABEL.coloc} csv={[{ name: "共起パターン", head: ["組", "大きさ", "参加指数", "参加率", "例", "p"], rows: () => co.patterns.map((p) => [p.types.map((t) => names[t]).join(" + "), p.types.length, p.pi, p.pr.join(" / "), p.instances, p.p]) }]} /> : null}
    </>
  );
}

function ItemsView({ v }: { v: Extract<an.AnValue, { kind: "items" }> }) {
  const { items, names } = v;
  const [tab, setTab] = useState<"rules" | "sets" | "graph">("rules");
  const fig = useRef<HTMLDivElement>(null);
  const label = (xs: number[]) => xs.map((x) => names[x]).join("・");
  const pairs = items.sets.filter((s) => s.items.length === 2).map((s) => {
    const [a, b] = s.items;
    const lift = s.support / ((items.itemCounts[a] / items.baskets) * (items.itemCounts[b] / items.baskets));
    return [a, b, lift] as [number, number, number];
  }).filter((e) => e[2] > 1);
  return (
    <>
      <Summary><li>まとまり {fmt(items.baskets)}・よく出る組 {fmt(items.sets.filter((s) => s.items.length > 1).length)}・規則 {fmt(items.rules.length)}</li></Summary>
      <ToggleGroup type="single" variant="outline" size="sm" className="seg" value={tab} aria-label="表示方法" onValueChange={(t) => { if (t) setTab(t as typeof tab); }}>
        <ToggleGroupItem value="rules" className="px-3 text-xs">規則</ToggleGroupItem>
        <ToggleGroupItem value="sets" className="px-3 text-xs">組</ToggleGroupItem>
        <ToggleGroupItem value="graph" className="px-3 text-xs">リフトの図</ToggleGroupItem>
      </ToggleGroup>
      {tab === "rules" ? <Table head={["条件部", "結論部", "支持度", "確信度", "リフト"]} rows={items.rules.slice(0, 300).map((r) => [label(r.from), label(r.to), fixed(r.support, 3), fixed(r.confidence, 3), fixed(r.lift, 2)])} /> : null}
      {tab === "sets" ? <Table head={["組", "まとまり", "支持度"]} rows={items.sets.slice(0, 300).map((s) => [label(s.items), fmt(s.count), fixed(s.support, 3)])} /> : null}
      {tab === "graph" ? <div ref={fig}><LiftGraph names={names} counts={items.itemCounts} edges={pairs} /></div> : null}
      <Note>支持度 = その組が出るまとまりの割合。確信度 = 条件部の組を含むまとまりのうち、結論部も含む割合。リフト = 確信度 ÷ 結論部のみの割合（1 超で共起の傾向）</Note>
      {tab === "rules" ? <Saves title="共起ルール" csv={[{ name: "共起ルール", head: ["条件部", "結論部", "支持度", "確信度", "リフト", "まとまりの数"], rows: () => items.rules.map((r) => [label(r.from), label(r.to), r.support, r.confidence, r.lift, r.count]) }]} /> : null}
      {tab === "sets" ? <Saves title="よく出る組" csv={[{ name: "よく出る組", head: ["組", "大きさ", "まとまり", "支持度"], rows: () => items.sets.map((x) => [label(x.items), x.items.length, x.count, x.support]) }]} /> : null}
      {tab === "graph" && pairs.length ? <Saves title="種類どうしのリフト" svg={fig} legend={[{ label: "線の太さ = リフト、点の大きさ = まとまりの数", color: cssColor("--s1"), icon: { shape: "circle" } }]}
        deck={(make, t) => make.sceneDeck(liftScene(liftLayout(items.itemCounts, pairs), names, {
          background: hexColor("var(--surface)"), node: hexColor("var(--s1)"), edge: opaque(hexColor("var(--s1)"), hexColor("var(--surface)"), 0.55), ink: hexColor("var(--foreground)"), muted: hexColor("var(--muted-foreground)"),
        }), t).pptx}
        csv={[{ name: "種類どうしのリフト", head: ["種類 1", "種類 2", "リフト", "まとまり（種類 1）", "まとまり（種類 2）"], rows: () => pairs.map(([a, b, l]) => [names[a], names[b], l, items.itemCounts[a], items.itemCounts[b]]) }]} /> : null}
    </>
  );
}

function Result() {
  const r = an.result.value;
  if (!r) return null;
  const v = r.value;
  const layer = an.layerByName(r.params.layer);
  const linked = Boolean(layer && sql.result.value && layer.data.at === sql.result.value.at);
  return (
    <div className="anResult flex flex-col gap-2 border-t pt-2.5">
      <Bar className="gap-2">
        <h3 className="text-sm font-semibold">{an.AN_LABEL[r.params.kind]}</h3>
        <Note>{r.seconds.toFixed(1)} 秒</Note>
        <Button variant="outline" size="xs" className="ml-auto" disabled={!linked} title={linked ? "結果の問い・地図のレイヤー・この分析の条件を分析ノートに追加" : "分析したレイヤーが現在の結果のものでないため追加不可"} onClick={() => void addToNote("map")}><NotebookPenIcon />ノートに追加</Button>
      </Bar>
      <Note>{r.params.layer}: {r.note}</Note>
      {layer && layer.data.at !== r.at ? <Notice quiet>結果が替わる前の行での分析。今の行で計算するには、もう一度「実行」</Notice> : null}
      {v.kind === "k" ? <KView v={v} /> : null}
      {v.kind === "knox" ? <KnoxView v={v} /> : null}
      {v.kind === "mantel" ? <MantelView v={v} /> : null}
      {v.kind === "hotspot" || v.kind === "emerging" ? <HotView v={v} /> : null}
      {v.kind === "coloc" ? <CoView v={v} /> : null}
      {v.kind === "items" ? <ItemsView v={v} /> : null}
    </div>
  );
}

export function AnalysisPanel() {
  const first = an.sourceLayers()[0]?.spec.name ?? "";
  useEffect(() => {
    if (first && !an.layerByName(an.params.value.layer)) an.setParams({ layer: first, typeCol: "", a: "", b: "", groupCol: "", weight: "" });
  }, [first]);
  return (
    <div className="anPanel flex flex-col gap-2.5 px-3 py-2">
      {!an.sourceLayers().length ? <Note>先に位置の列のある結果を出す（レイヤーになる）。分析はそのレイヤーの点（位置・時刻・種類の列）で計算</Note> : <Form />}
      <Result />
    </div>
  );
}
