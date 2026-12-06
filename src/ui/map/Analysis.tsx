// 地図の横の「分析」: クロス K 関数・共起パターン・ノックス検定・マンテル検定・時空間ホットスポット・エマージングホットスポット。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { columnRoles } from "../../map/spec";
import { EMERGING, HOTSPOT, cssColor } from "../../map/colors";
import { csvText } from "../../sql/csv";
import { HOT_LABEL, patternName } from "../../stats/hotspot";
import { ticks, fmtNum } from "../sql/Chart";
import * as ms from "./state";
import * as an from "./analysis";
import { addToNote } from "../sql/Side";
import * as sql from "../sql/state";
import { S } from "../../core/data.js";
import { hexColor } from "../../icons/picker";
import { sourceNote, svgFigure, tableFigure, type FigureText, type LegendItem } from "../../export/figure";
import { PPTX_TYPE, chartDeck, opaque, pptxBytes, sceneDeck, tableDeck, type DeckText } from "../../export/pptx";
import { fileStamp, safeName, saveBlob, saveCanvas, saveCsv } from "../../export/save";
import { LIFT_SIZE, giDeck, kDeck, knoxTable, knoxTone, liftLayout, liftScene, mantelDeck } from "./analysis-figures";
import type PptxGenJS from "pptxgenjs";

const fmt = (n: number) => n.toLocaleString("ja-JP");
const fixed = (v: number, d = 3) => (Number.isFinite(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "—");
const pText = (p: number | null) => (p === null ? "—" : p < 0.001 ? "< 0.001" : fixed(p, 3));
const meters = (m: number) => (m >= 1000 ? `${fixed(m / 1000, 2)} km` : `${fixed(m, 0)} m`);

// ---- グラフ -------------------------------------------------------------------------------------

interface Line { ys: number[]; color: string; label: string; dash?: boolean }

/** 折れ線（包絡線の帯と、目安の横線つき）。マウスを乗せると値。 */
function LineChart({ xs, lines, band, guides = [], xFmt = fmtNum, yName, xName, dots }: {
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
  const move = (e: MouseEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    xs.forEach((x, i) => { if (Math.abs(sx(x) - px) < Math.abs(sx(xs[best]) - px)) best = i; });
    setHover(best);
  };
  return (
    <div class="anChart chartBox" onMouseLeave={() => setHover(null)}>
      <div class="legend">
        {lines.map((l) => <span key={l.label}><i style={{ background: l.color }} /> {l.label}</span>)}
        {band ? <span><i class="band" /> {band.label}</span> : null}
      </div>
      <svg ref={svg} viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${yName}（横は ${xName}）`} onMouseMove={move}>
        {ty.map((v) => <g key={`y${v}`}><line class="grid" x1={m.l} x2={m.l + pw} y1={sy(v)} y2={sy(v)} /><text class="tick" x={m.l - 5} y={sy(v) + 4} text-anchor="end">{fmtNum(v)}</text></g>)}
        {tx.map((v) => <text key={`x${v}`} class="tick" x={sx(v)} y={m.t + ph + 16} text-anchor="middle">{xFmt(v)}</text>)}
        {area ? <path d={area} class="envelope" /> : null}
        {lo < 0 && hi > 0 ? <line class="axis" x1={m.l} x2={m.l + pw} y1={sy(0)} y2={sy(0)} /> : null}
        {guides.map((g) => <g key={g.label + g.y}><line class="guide" x1={m.l} x2={m.l + pw} y1={sy(g.y)} y2={sy(g.y)} /><text class="tick" x={m.l + pw - 2} y={sy(g.y) - 3} text-anchor="end">{g.label}</text></g>)}
        {lines.map((l) => <path key={l.label} d={path(l.ys)} class="line" style={{ stroke: l.color, strokeDasharray: l.dash ? "4 3" : undefined }} />)}
        {dots ? lines[0].ys.map((y, i) => (Number.isFinite(y) ? <circle key={i} cx={sx(xs[i])} cy={sy(y)} r={4} class="dot" style={{ fill: dots[i] }} /> : null)) : null}
        {hover !== null ? <line class="cross" x1={sx(xs[hover])} x2={sx(xs[hover])} y1={m.t} y2={m.t + ph} /> : null}
      </svg>
      <div class="axisNames">横: {xName}・縦: {yName}</div>
      {hover !== null ? (
        <div class="chartTip" style={{ left: `${Math.min(70, (sx(xs[hover]) / W) * 100)}%`, top: "28px" }}>
          <div><span class="k">{xName}</span> {xFmt(xs[hover])}</div>
          {lines.map((l) => <div key={l.label}><span class="k">{l.label}</span> {fixed(l.ys[hover], 3)}</div>)}
          {band ? <div><span class="k">包絡線</span> {fixed(band.lo[hover], 3)} 〜 {fixed(band.hi[hover], 3)}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** 散布図（マンテル検定の距離どうし）。 */
function Scatter({ pts, xName, yName }: { pts: [number, number][]; xName: string; yName: string }) {
  const W = 400, H = 210, m = { l: 46, r: 10, t: 10, b: 30 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const xmax = Math.max(1e-9, ...pts.map((p) => p[0])), ymax = Math.max(1e-9, ...pts.map((p) => p[1]));
  const sx = (v: number) => m.l + (v / xmax) * pw, sy = (v: number) => m.t + ph - (v / ymax) * ph;
  const color = cssColor("--s1");
  return (
    <div class="anChart chartBox">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${yName}と${xName}の散布図`}>
        {ticks(0, ymax, 4).map((v) => <g key={`y${v}`}><line class="grid" x1={m.l} x2={m.l + pw} y1={sy(v)} y2={sy(v)} /><text class="tick" x={m.l - 5} y={sy(v) + 4} text-anchor="end">{fmtNum(v)}</text></g>)}
        {ticks(0, xmax, 5).map((v) => <text key={`x${v}`} class="tick" x={sx(v)} y={m.t + ph + 16} text-anchor="middle">{fmtNum(v)}</text>)}
        {pts.map(([x, y], i) => <circle key={i} cx={sx(x)} cy={sy(y)} r={2} style={{ fill: color, opacity: 0.35 }} />)}
      </svg>
      <div class="axisNames">横: {xName}・縦: {yName}</div>
    </div>
  );
}

/** 種類どうしのつながり（リフト）の小さな図: 円に並べ、線の太さがリフト。 */
function LiftGraph({ names, counts, edges }: { names: string[]; counts: number[]; edges: [number, number, number][] }) {
  if (!edges.length) return <p class="note">リフトが 1 を超える 2 種類の組がない。</p>;
  const lay = liftLayout(counts, edges);
  return (
    <div class="anChart chartBox">
      <svg viewBox={`0 0 ${LIFT_SIZE.w} ${LIFT_SIZE.h}`} width="100%" role="img" aria-label="種類どうしのリフトの図">
        {lay.edges.map((e) => (
          <g key={`${e.a}-${e.b}`}><line x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2} class="edge" style={{ strokeWidth: e.width }}><title>{`${names[e.a]} と ${names[e.b]}: リフト ${fixed(e.lift, 2)}`}</title></line>
            <text class="tick" x={(e.x1 + e.x2) / 2} y={(e.y1 + e.y2) / 2 - 3} text-anchor="middle">{fixed(e.lift, 2)}</text></g>
        ))}
        {lay.nodes.map((n) => (
          <g key={n.n}><circle cx={n.x} cy={n.y} r={n.r} class="node"><title>{`${names[n.n]}: ${fmt(counts[n.n])} のまとまり`}</title></circle>
            <text class="cat" x={n.x} y={n.labelY} text-anchor="middle">{names[n.n]}</text></g>
        ))}
      </svg>
    </div>
  );
}

// ---- 入力 ---------------------------------------------------------------------------------------

function Field({ label, children, hint }: { label: string; children: ComponentChildren; hint?: string }) {
  return <label title={hint}>{label} {children}</label>;
}

function Num({ value, onChange, min = 0, step = "any", width }: { value: number; onChange: (v: number) => void; min?: number; step?: string; width?: string }) {
  return <input type="number" min={min} step={step} value={value} style={width ? { width } : undefined} onChange={(e) => { const v = Number((e.target as HTMLInputElement).value); if (Number.isFinite(v) && v >= min) onChange(v); }} />;
}

function Select({ value, onChange, options, empty }: { value: string; onChange: (v: string) => void; options: [string, string][]; empty?: string }) {
  return (
    <select value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      {empty !== undefined ? <option value="">{empty}</option> : null}
      {value && !options.some(([v]) => v === value) ? <option value={value}>{value}（ない）</option> : null}
      {options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
    </select>
  );
}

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
    <div class="anForm">
      <Field label="分析">
        <select value={k} onChange={(e) => set({ kind: (e.target as HTMLSelectElement).value as an.AnKind })}>
          {an.AN_ORDER.map((x) => <option key={x} value={x}>{an.AN_LABEL[x]}</option>)}
        </select>
      </Field>
      <p class="note">{an.AN_HINT[k]}</p>
      <Field label="層">
        <Select value={p.layer} onChange={(v) => set({ layer: v, typeCol: "", a: "", b: "", groupCol: "", weight: "" })} options={sources.map((l) => [l.spec.name, `${l.spec.name}（${fmt(l.data.rows.length)} 行）`])} empty="（選ぶ）" />
      </Field>
      {layer && !layer.spec.time && (k === "knox" || k === "mantel" || k === "hotspot" || k === "emerging") ? <div class="err">この層には時刻の列がない（層の決め方で選ぶ）</div> : null}
      {usesType && layer ? (
        <>
          {k === "items" ? <Field label="まとまりの列" hint="同じ値の行を 1 つのまとまりにする（画像の ID・地域・日など）"><Select value={p.groupCol} onChange={(v) => set({ groupCol: v })} options={[...(roles?.time ?? []).map((c) => [`${an.DAY_PREFIX}${c}`, `${c} の日`] as [string, string]), ...textCols.map((c) => [c, c] as [string, string])]} empty="（選ぶ）" /></Field> : null}
          <Field label="種類の列"><Select value={p.typeCol} onChange={(v) => set({ typeCol: v, a: "", b: "" })} options={textCols.map((c) => [c, c])} empty={k === "k" ? "（なし: すべての行が A）" : "（選ぶ）"} /></Field>
        </>
      ) : null}
      {k === "k" && layer ? (
        <>
          {p.typeCol ? <Field label="A"><Select value={p.a} onChange={(v) => set({ a: v, b: p.b === `v:${v}` ? "" : p.b })} options={kinds.map(([v, n]) => [v, `${v}（${fmt(n)}）`])} empty="（すべての行）" /></Field> : null}
          <Field label="B" hint="A のまわりの B を数える。なしなら A どうし（1 種類の K 関数）">
            <Select value={p.b} onChange={(v) => set({ b: v })} empty="（なし: A どうし）" options={[
              ...kinds.filter(([v]) => v !== p.a).map(([v, n]) => [`v:${v}`, `${v}（${fmt(n)}）`] as [string, string]),
              ...sources.filter((l) => l.spec.name !== p.layer).map((l) => [`l:${l.spec.name}`, `層「${l.spec.name}」のすべての行`] as [string, string]),
            ]} />
          </Field>
          <Field label="最大の距離" hint="0 は自動（範囲の短い辺の 1/4）"><Num value={p.rmax} onChange={(v) => set({ rmax: v })} /> m（0 は自動）</Field>
        </>
      ) : null}
      {k === "coloc" ? (
        <>
          <Field label="近さ"><Num value={p.dist} min={0.001} onChange={(v) => set({ dist: v })} /> m 以内</Field>
          <Field label="時間差" hint="0 は時間を見ない"><Num value={p.dtDays} onChange={(v) => set({ dtDays: v })} /> 日以内（0 は見ない）</Field>
          <Field label="参加指数の下限"><Num value={p.minPI} step="0.05" onChange={(v) => set({ minPI: Math.min(1, v) })} /></Field>
          <Field label="組の大きさ"><select value={p.maxSize} onChange={(e) => set({ maxSize: Number((e.target as HTMLSelectElement).value) })}><option value={2}>2 種類まで</option><option value={3}>3 種類まで</option><option value={4}>4 種類まで</option></select></Field>
        </>
      ) : null}
      {k === "items" ? (
        <>
          <Field label="支持度の下限" hint="その組が出るまとまりの割合"><Num value={p.minSupport} step="0.01" onChange={(v) => set({ minSupport: Math.min(1, v) })} /></Field>
          <Field label="確信度の下限" hint="A のあるまとまりのうち B もある割合"><Num value={p.minConfidence} step="0.05" onChange={(v) => set({ minConfidence: Math.min(1, v) })} /></Field>
          <Field label="組の大きさ"><select value={p.maxSize} onChange={(e) => set({ maxSize: Number((e.target as HTMLSelectElement).value) })}><option value={2}>2 種類まで</option><option value={3}>3 種類まで</option><option value={4}>4 種類まで</option></select></Field>
        </>
      ) : null}
      {k === "knox" ? (
        <>
          <Field label="場所の近さ" hint="カンマで区切っていくつでも"><input type="text" value={p.dsList} onChange={(e) => set({ dsList: (e.target as HTMLInputElement).value })} /> m</Field>
          <Field label="時間の近さ"><input type="text" value={p.dtList} onChange={(e) => set({ dtList: (e.target as HTMLInputElement).value })} /> 日</Field>
        </>
      ) : null}
      {k === "mantel" ? <Field label="点の上限" hint="多いと時間がかかるので、超えたら抜き出す"><Num value={p.maxN} min={10} step="100" onChange={(v) => set({ maxN: v })} /></Field> : null}
      {k === "hotspot" || k === "emerging" ? (
        <>
          <Field label="格子">
            <select value={p.shape} onChange={(e) => set({ shape: (e.target as HTMLSelectElement).value as "hex" | "square" })}><option value="hex">六角形</option><option value="square">四角</option></select>
            <Num value={p.cellKm} min={0.001} onChange={(v) => set({ cellKm: v })} width="5em" /> km
          </Field>
          <Field label="時間の幅">
            <Num value={p.step} min={0.001} onChange={(v) => set({ step: v })} width="5em" />
            <select value={p.stepUnit} onChange={(e) => set({ stepUnit: (e.target as HTMLSelectElement).value as "hour" | "day" })}><option value="hour">時間</option><option value="day">日</option></select>
          </Field>
          <Field label="場所の近さ" hint="中心どうしがこの距離以内の格子をまわりとする。0 は隣の格子"><Num value={p.nearKm} onChange={(v) => set({ nearKm: v })} width="5em" /> km（0 は隣）</Field>
          <Field label="時間の近さ" hint="前のいくつの時間の幅までまわりに入れるか"><Num value={p.back} step="1" onChange={(v) => set({ back: Math.floor(v) })} width="4em" /> 個前まで</Field>
          <Field label="数える値"><Select value={p.weight} onChange={(v) => set({ weight: v })} options={numCols.map((c) => [c, `${c} の合計`])} empty="（点の数）" /></Field>
        </>
      ) : null}
      {k !== "items" ? <Field label="範囲" hint="範囲の外の点は数えない"><Select value={p.area} onChange={(v) => set({ area: v })} options={an.areaLayers().map((l) => [l.spec.name, `面の層「${l.spec.name}」`])} empty="点を囲む凸包" /></Field> : null}
      {ms.timeWindow.value ? <label class="check"><input type="checkbox" checked={p.onlyWindow} onChange={(e) => set({ onlyWindow: (e.target as HTMLInputElement).checked })} /> 時間の帯で選んだ期間だけ</label> : null}
      {usesSim ? (
        <Field label="入れ替えの回数" hint="多いほど p 値が細かくなる（時間もかかる）">
          <select value={p.nsim} onChange={(e) => set({ nsim: Number((e.target as HTMLSelectElement).value) })}><option value={19}>19 回</option><option value={99}>99 回</option><option value={999}>999 回</option></select>
          乱数の種 <Num value={p.seed} min={1} step="1" width="5em" onChange={(v) => set({ seed: Math.floor(v) })} />
        </Field>
      ) : null}
      <div class="bar left">
        <button type="button" class="primary" disabled={an.running.value || !layer} onClick={() => void an.run()}>実行</button>
        {an.running.value ? <button type="button" onClick={() => an.cancel()}>取消</button> : null}
        {an.running.value ? <span class="progress"><i style={{ width: `${Math.round(an.progress.value * 100)}%` }} /></span> : null}
      </div>
      {an.error.value ? <div class="err">{an.error.value}</div> : null}
    </div>
  );
}

// ---- 答え ---------------------------------------------------------------------------------------

function Table({ head, rows, onRow, active }: { head: string[]; rows: ComponentChildren[][]; onRow?: (i: number) => void; active?: number | null }) {
  return (
    <div class="anTable">
      <table>
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} class={`${onRow ? "click" : ""}${active === i ? " on" : ""}`} onClick={onRow ? () => onRow(i) : undefined}>{r.map((c, k) => <td key={k}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** 図と表の文字（題・層と条件・凡例・出どころ）。 */
function figText(title: string, legend?: LegendItem[], axes = ""): FigureText {
  const r = an.result.value!;
  return { title, subtitle: [`${r.params.layer}: ${r.note}`, axes].filter(Boolean).join("・"), legend, note: sourceNote(S.fileName) };
}

interface CsvSpec { label?: string; name: string; head: string[]; rows: () => unknown[][] }

/** 図の保存（PNG・PowerPoint）と表の CSV のボタン。svg は図の入った箱（その中の svg を画像にする）。 */
function Saves({ title, legend, axes, svg, png, deck, csv = [] }: {
  title: string; legend?: LegendItem[]; axes?: string;
  svg?: { current: HTMLElement | null }; png?: (t: FigureText) => HTMLCanvasElement;
  deck?: (t: DeckText) => PptxGenJS; csv?: CsvSpec[];
}) {
  const toPng = async () => {
    const t = figText(title, legend, axes);
    const el = svg?.current?.querySelector("svg");
    const c = png ? png(t) : el ? await svgFigure(el, t) : null;
    if (c) await saveCanvas(`${safeName(title)}_${fileStamp()}.png`, c);
  };
  const toPptx = async () => {
    const t = figText(title, legend, axes);
    const bytes = await pptxBytes(deck!({ title: t.title, subtitle: t.subtitle, note: t.note }));
    saveBlob(`${safeName(title)}_${fileStamp()}.pptx`, new Blob([bytes as BlobPart], { type: PPTX_TYPE }));
  };
  return (
    <div class="bar left anSave">
      {svg || png ? <button type="button" class="small" title="題と凡例をつけた画像" onClick={() => void toPng()}>PNG で保存</button> : null}
      {deck ? <button type="button" class="small" title="PowerPoint の 1 枚" onClick={() => void toPptx()}>PowerPoint で保存</button> : null}
      {csv.map((c) => <button key={c.name} type="button" class="small" onClick={() => saveCsv(`${safeName(c.name)}_${fileStamp()}.csv`, csvText(c.head, c.rows()))}>{c.label ?? "CSV で保存"}</button>)}
    </div>
  );
}

function KView({ v }: { v: Extract<an.AnValue, { kind: "k" }> }) {
  const { k } = v;
  const b = v.bLabel || v.aLabel;
  const span = (r: [number, number]) => (r[0] === r[1] ? meters(r[0]) : `${meters(r[0])}〜${meters(r[1])}`);
  const km = k.r[k.r.length - 1] >= 5000;
  const fig = useRef<HTMLDivElement>(null);
  const bandLabel = `包絡線（${v.bLabel ? "種類の入れ替え" : "一様にばらまいた点"} ${fmt(k.nsim)} 回）`;
  const title = `${an.AN_LABEL.k}: ${v.aLabel}${v.bLabel ? ` と ${v.bLabel}` : ""}`;
  return (
    <>
      <ul class="anSum">
        {k.above.map((r) => <li key={`a${r[0]}`}><b>{span(r)}</b> で、{v.aLabel} のまわりに {b} が偶然より<b>多い</b>（集まる）</li>)}
        {k.below.map((r) => <li key={`b${r[0]}`}><b>{span(r)}</b> で、{v.aLabel} のまわりに {b} が偶然より<b>少ない</b>（離れる）</li>)}
        {!k.above.length && !k.below.length ? <li>どの距離でも包絡線の中（偶然と見分けられない）</li> : null}
      </ul>
      <div ref={fig}><LineChart xs={k.r} xName={km ? "距離（km）" : "距離（m）"} yName="L(r) − r（m）" xFmt={km ? (x) => fmtNum(x / 1000) : fmtNum} lines={[{ ys: k.l, color: cssColor("--s1"), label: "L(r) − r（観測）" }]}
        band={k.nsim ? { lo: k.lo, hi: k.hi, label: bandLabel } : undefined} /></div>
      <p class="note">0 より上はその距離で偶然より多い、下は少ない。包絡線の外が有意（各距離で {k.nsim ? fixed(2 / (k.nsim + 1) * 100, 1) : "—"}% 水準）。端の補正: 境界から r より内側の点だけを中心にする。</p>
      <Saves title={title} svg={fig} axes={`横: ${km ? "距離（km）" : "距離（m）"}・縦: L(r) − r（m）`}
        legend={[{ label: "L(r) − r（観測）", color: cssColor("--s1") }, ...(k.nsim ? [{ label: bandLabel, color: opaque(cssColor("--muted"), cssColor("--surface"), 0.3) }] : [])]}
        deck={(t) => chartDeck(kDeck(k, { line: hexColor("var(--s1)"), band: hexColor("var(--muted)") }), t)}
        csv={[{ name: "K関数", head: ["距離_m", "K", "L-r", "包絡線_下", "包絡線_上"], rows: () => k.r.map((r, i) => [r, k.k[i], k.l[i], k.lo[i], k.hi[i]]) }]} />
    </>
  );
}

function KnoxView({ v }: { v: Extract<an.AnValue, { kind: "knox" }> }) {
  const { knox } = v;
  const ds = [...new Set(knox.cells.map((c) => c.ds))], dt = [...new Set(knox.cells.map((c) => c.dt))];
  const cell = (a: number, b: number) => knox.cells.find((c) => c.ds === a && c.dt === b)!;
  const tone = (c: { p: number; ratio: number }) => (knoxTone(c) ? `s${knoxTone(c)}` : "");
  const best = [...knox.cells].sort((a, b) => a.p - b.p || b.ratio - a.ratio)[0];
  return (
    <>
      <ul class="anSum">
        <li>点 {fmt(knox.n)}・組 {fmt(knox.pairs)}・時刻の入れ替え {fmt(knox.nsim)} 回</li>
        {best && best.p <= 0.05 && best.ratio > 1 ? <li><b>{meters(best.ds)} 以内・{fixed(best.dt / 86400000, 2)} 日以内</b>の組が期待の {fixed(best.ratio, 2)} 倍（p = {pText(best.p)}）。近い場所・近い時期に<b>続けて起きている</b></li> : <li>近い場所・近い時期の組は、偶然と見分けられない</li>}
      </ul>
      <div class="anTable knox">
        <table>
          <thead><tr><th>場所 ＼ 時間</th>{dt.map((b) => <th key={b}>{fixed(b / 86400000, 2)} 日以内</th>)}</tr></thead>
          <tbody>{ds.map((a) => <tr key={a}><th>{meters(a)} 以内</th>{dt.map((b) => {
            const c = cell(a, b);
            return <td key={b} class={tone(c)} title={`観測 ${fmt(c.observed)}・期待 ${fixed(c.expected, 2)}`}><b>{fixed(c.ratio, 2)} 倍</b><span class="note">{fmt(c.observed)} / {fixed(c.expected, 1)}</span><span class="note">p {pText(c.p)}</span></td>;
          })}</tr>)}</tbody>
        </table>
      </div>
      <p class="note">各ますは「観測 / 期待」と比。色: 期待より多く p ≤ 0.1・0.05・0.01 で濃くなる。</p>
      <Saves title={an.AN_LABEL.knox}
        png={(t) => { const tb = knoxTable(knox); return tableFigure({ ...tb, rowHead: true }, { ...t, note: [t.note, "比・観測 / 期待・p。色は期待より多く p ≤ 0.1・0.05・0.01"].join("。") }); }}
        deck={(t) => { const tb = knoxTable(knox); return tableDeck(tb.head, tb.rows, { ...t, note: [t.note, "比・観測 / 期待・p。色は期待より多く p ≤ 0.1・0.05・0.01"].join("。") }, tb.fill); }}
        csv={[{ name: "ノックス検定", head: ["場所の近さ_m", "時間の近さ_日", "観測", "期待", "比", "p"], rows: () => knox.cells.map((c) => [c.ds, c.dt / 86400000, c.observed, c.expected, c.ratio, c.p]) }]} />
    </>
  );
}

function MantelView({ v }: { v: Extract<an.AnValue, { kind: "mantel" }> }) {
  const m = v.mantel;
  const fig = useRef<HTMLDivElement>(null);
  return (
    <>
      <ul class="anSum">
        <li>相関 r = <b>{fixed(m.r, 3)}</b>、p = <b>{pText(m.p)}</b>（時刻の入れ替え {fmt(m.nsim)} 回、点 {fmt(m.n)}）</li>
        <li>{m.p <= 0.05 && m.r > 0 ? "近い場所どうしは近い時期に起きている（正の相関が有意）" : "場所の離れ方と時間の離れ方に、偶然を超える相関はない"}</li>
      </ul>
      <div ref={fig}><Scatter pts={m.sample} xName="場所の距離（km）" yName="時間の差（日）" /></div>
      <p class="note">散布図は組から {fmt(m.sample.length)} 組を抜き出したもの。p は相関が観測以上になる割合（片側）。</p>
      <Saves title={`${an.AN_LABEL.mantel}（r = ${fixed(m.r, 3)}・p = ${pText(m.p)}）`} svg={fig} axes="横: 場所の距離（km）・縦: 時間の差（日）"
        deck={(t) => chartDeck(mantelDeck(m, hexColor("var(--s1)")), t)}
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
  const cellsButton = layer ? <button type="button" class="small" title="地図の層の行（格子・時間ごとの値と判定、形は WKT）" onClick={() => ms.layerCsv(layer)}>格子ごと（CSV）</button> : null;
  if (!e) {
    return (
      <>
        <ul class="anSum"><li>格子 {fmt(cube.L)}・時間 {fmt(cube.T)} 区切り（箱 {fmt(cube.L * cube.T)}）・まわりの格子 平均 {fixed(cube.neighbors, 1)}（自分を入れる）</li></ul>
        <Table head={["判定", "最後の区切り", "全部の箱"]} rows={levels.map((lv) => [<span class="chip"><i style={{ background: HOTSPOT[lv] }} />{HOT_LABEL[lv]}</span>, fmt(lastCount(lv)), fmt(allCount(lv))])} />
        <p class="note">地図の層「時空間ホットスポット」で、時間の帯は最後の区切りにしてある。帯を動かすか「再生」で移り変わりを見る。有意は FDR で補正した Gi*。</p>
        <button type="button" class="small" onClick={() => { ms.timeWindow.value = [cube.starts[cube.T - 1], cube.starts[cube.T - 1] + v.stepMs - 1]; }}>最後の区切りを見る</button>
        <div class="bar left anSave">
          <button type="button" class="small" onClick={() => saveCsv(`${an.AN_LABEL.hotspot}_${fileStamp()}.csv`, csvText(["判定", "段", "最後の区切り", "全部の箱"], levels.map((lv) => [HOT_LABEL[lv], lv, lastCount(lv), allCount(lv)])))}>CSV で保存</button>
          {cellsButton}
        </div>
      </>
    );
  }
  const counts = new Map<string, number>();
  e.pattern.forEach((p, l) => { const n = patternName(p, e.hot[l]); counts.set(n, (counts.get(n) ?? 0) + 1); });
  const colors = new Map(EMERGING);
  const series = pick !== null && pick < cube.L ? Array.from(cube.z.subarray(pick * cube.T, (pick + 1) * cube.T)) : null;
  return (
    <>
      <ul class="anSum"><li>格子 {fmt(cube.L)}・時間 {fmt(cube.T)} 区切り。傾向は Gi* の z の並びに Mann-Kendall（95%）、ホット・コールドは 90%（FDR で補正）</li></ul>
      <Table head={["種類", "格子の数"]} rows={EMERGING.filter(([n]) => counts.has(n)).map(([n]) => [<span class="chip"><i style={{ background: colors.get(n) }} />{n}</span>, fmt(counts.get(n)!)])} />
      <div class="bar left anSave">
        <button type="button" class="small" onClick={() => saveCsv(`${an.AN_LABEL.emerging}_${fileStamp()}.csv`, csvText(["種類", "格子の数"], EMERGING.filter(([n]) => counts.has(n)).map(([n]) => [n, counts.get(n)!])))}>CSV で保存</button>
        {cellsButton}
      </div>
      {series ? (
        <>
          <h4>格子 {pick! + 1}: {patternName(e.pattern[pick!], e.hot[pick!])}（傾向の z {fixed(e.trendZ[pick!], 2)}・p {pText(e.trendP[pick!])}）</h4>
          <div ref={fig}><LineChart xs={cube.starts} xName="時間" yName="Gi* の z" xFmt={(t) => an.timeText(t).slice(5, 10)}
            lines={[{ ys: series, color: cssColor("--text"), label: "Gi* の z" }]} dots={Array.from(cube.level.subarray(pick! * cube.T, (pick! + 1) * cube.T), (lv) => HOTSPOT[lv])}
            guides={[{ y: 1.645, label: "" }, { y: 1.96, label: "" }, { y: -1.645, label: "" }, { y: -1.96, label: "" }]} /></div>
          <p class="note">点の色はその時間の判定（FDR で補正したあと）。破線は補正前の 90%・95% の目安（±1.645・±1.96）。</p>
          <Saves title={`格子 ${pick! + 1} の Gi* の z（${patternName(e.pattern[pick!], e.hot[pick!])}）`} svg={fig} axes="横: 時間・縦: Gi* の z"
            legend={[3, 2, 1, 0, -1, -2, -3].filter((lv) => cube.level.subarray(pick! * cube.T, (pick! + 1) * cube.T).includes(lv)).map((lv) => ({ label: HOT_LABEL[lv], color: HOTSPOT[lv], icon: { shape: "circle" as const } }))}
            deck={(t) => chartDeck(giDeck(cube.starts, series, v.stepMs, hexColor("var(--text)")), t)}
            csv={[{ name: `格子${pick! + 1}_Gi`, head: ["時間", "点の数", "Gi* の z", "p 値", "判定"], rows: () => Array.from({ length: cube.T }, (_x, t) => { const b = pick! * cube.T + t; return [an.timeText(cube.starts[t]), cube.count[b], cube.z[b], cube.p[b], HOT_LABEL[cube.level[b]]]; }) }]} />
        </>
      ) : <p class="note">地図の格子を押すと、その場所の Gi* の時系列が出る。</p>}
    </>
  );
}

function CoView({ v }: { v: Extract<an.AnValue, { kind: "coloc" }> }) {
  const { co, names } = v;
  const shown = an.shownPattern.value;
  return (
    <>
      <ul class="anSum">
        <li>点 {fmt(co.n)}・{co.patterns.length ? `${fmt(co.patterns.length)} 組が参加指数の下限を超えた` : "参加指数の下限を超えた組はない"}{co.nsim ? `・種類の入れ替え ${fmt(co.nsim)} 回` : ""}</li>
        {co.note ? <li>{co.note}</li> : null}
      </ul>
      {co.patterns.length ? <Table head={["組", "参加指数", "参加率", "例", "p"]} active={shown}
        onRow={(i) => an.showPattern(i)}
        rows={co.patterns.slice(0, 300).map((p) => [p.types.map((t) => names[t]).join(" + "), fixed(p.pi, 3), p.pr.map((x) => fixed(x, 2)).join("・"), fmt(p.instances), pText(p.p)])} /> : null}
      <p class="note">参加指数 = 組の種類ごとの「例に入る点の割合」（参加率）のいちばん小さい値。行を押すと、その組の例を地図に線で出す。</p>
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
      <ul class="anSum"><li>まとまり {fmt(items.baskets)}・よく出る組 {fmt(items.sets.filter((s) => s.items.length > 1).length)}・規則 {fmt(items.rules.length)}</li></ul>
      <span class="seg small">
        <button type="button" class={tab === "rules" ? "on" : ""} onClick={() => setTab("rules")}>規則</button>
        <button type="button" class={tab === "sets" ? "on" : ""} onClick={() => setTab("sets")}>組</button>
        <button type="button" class={tab === "graph" ? "on" : ""} onClick={() => setTab("graph")}>リフトの図</button>
      </span>
      {tab === "rules" ? <Table head={["あれば", "ある", "支持度", "確信度", "リフト"]} rows={items.rules.slice(0, 300).map((r) => [label(r.from), label(r.to), fixed(r.support, 3), fixed(r.confidence, 3), fixed(r.lift, 2)])} /> : null}
      {tab === "sets" ? <Table head={["組", "まとまり", "支持度"]} rows={items.sets.slice(0, 300).map((s) => [label(s.items), fmt(s.count), fixed(s.support, 3)])} /> : null}
      {tab === "graph" ? <div ref={fig}><LiftGraph names={names} counts={items.itemCounts} edges={pairs} /></div> : null}
      <p class="note">支持度 = その組が出るまとまりの割合。確信度 = 「あれば」の組があるまとまりのうち「ある」もある割合。リフト = 確信度 ÷ 「ある」だけの割合（1 より大きいと一緒に出やすい）。</p>
      {tab === "rules" ? <Saves title="共起ルール" csv={[{ name: "共起ルール", head: ["あれば", "ある", "支持度", "確信度", "リフト", "まとまりの数"], rows: () => items.rules.map((r) => [label(r.from), label(r.to), r.support, r.confidence, r.lift, r.count]) }]} /> : null}
      {tab === "sets" ? <Saves title="よく出る組" csv={[{ name: "よく出る組", head: ["組", "大きさ", "まとまり", "支持度"], rows: () => items.sets.map((x) => [label(x.items), x.items.length, x.count, x.support]) }]} /> : null}
      {tab === "graph" && pairs.length ? <Saves title="種類どうしのリフト" svg={fig} legend={[{ label: "線の太さ = リフト、点の大きさ = まとまりの数", color: cssColor("--s1"), icon: { shape: "circle" } }]}
        deck={(t) => sceneDeck(liftScene(liftLayout(items.itemCounts, pairs), names, {
          background: hexColor("var(--surface)"), node: hexColor("var(--s1)"), edge: opaque(hexColor("var(--s1)"), hexColor("var(--surface)"), 0.55), ink: hexColor("var(--text)"), muted: hexColor("var(--muted)"),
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
    <div class="anResult">
      <div class="bar">
        <h3>{an.AN_LABEL[r.params.kind]}</h3>
        <span class="note">{r.seconds.toFixed(1)} 秒</span>
        <span class="spacer" />
        <button type="button" class="small" disabled={!linked} title={linked ? "結果の問い・地図の層・この分析の条件を分析ノートに足す" : "分析した層が今の結果のものでないので足せない"} onClick={() => void addToNote("map")}>ノートに足す</button>
      </div>
      <p class="note">{r.params.layer}: {r.note}</p>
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
    <div class="anPanel">
      {!an.sourceLayers().length ? <p class="note pad">先に SQL・SPARQL の結果の「地図で見る」で層を作る。分析はその層の点（位置・時刻・種類の列）で計算する。</p> : <Form />}
      <Result />
    </div>
  );
}
