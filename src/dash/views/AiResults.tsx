// 表示の部品「AI 結果」（A16）の中身: 画像ごと（検出の数・確信度の分布・照合の数）、照合（まとめ・クラスごと・PR カーブ）、
// モデルの推移（適合率・再現率・F1）。計算は ai-results.ts（MIKAGE の AI 検出の精度評価と同じ決め方）。
// 正解は、見え方の「正解のデータ」（観測記録を読むデータ。自動は観測記録らしいデータ）の、検出のある画像の記録。
import { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import * as sql from "../../ui/sql/state";
import { S } from "../../core/data";
import { useData } from "../mikage-views";
import { cn } from "@/lib/utils";
import { Check, FieldRow, InlineField, Note, Notice } from "@/components/app";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { Answer } from "../../ui/sql/state";
import { dayText } from "../../core/zone";
import { quoteName } from "../../sql/text";
import type { Panel } from "../model";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { Num } from "./common";
import * as st from "../state";
import {
  type AiOpts, type AiTab, type Evaluation, type ImageRow, type ModelTrend, type PrPoint, AI_ROLE_LABEL, AI_ROLES, AI_TABS, FN, TREND_BINS, FP, SCORE_BINS, TP, aiColumns, bestStep, byImage,
  aiOptsOf, detectionsOf, earlierRuns, f1Of, judgeable, match, meanIou, numberText, pairsOf, prPrecision, prRecall, precisionOf, recallOf, summary, trends, truthColumns, truthsOf,
} from "../ai-results";

const fmt = (n: number) => n.toLocaleString("ja-JP");
/** 判定の色（MIKAGE の精度評価の印: 正検出は緑、誤検出は赤、見落としは橙）。色だけにせず、言葉と並べる。 */
export const JUDGE_COLORS: Record<string, string> = { [TP]: "var(--success)", [FP]: "var(--destructive)", [FN]: "var(--warning)" };

/** 正解のデータ（"" は観測記録らしいデータを探す、"-" は照合しない）。 */
export function truthData(opts: AiOpts, self: string): string {
  if (opts.truth === "-") return "";
  const names = st.layout.peek().data.map((d) => d.name).filter((n) => n !== self);
  if (opts.truth) return names.includes(opts.truth) ? opts.truth : "";
  return names.find((n) => {
    const c = st.dataColumns(n);
    const t = truthColumns(c);
    return Boolean(t.image && t.present && (t.shape || (t.lon && t.lat)));
  }) ?? "";
}

/** 設定ファイルの AI のクラスと種別の対応（aiResultSources・aiModels の kinds。先に書いたものが勝つ）。 */
function configKinds(): Record<string, string> {
  const raw = S.cfg?.raw ?? {};
  const out: Record<string, string> = {};
  for (const key of ["aiResultSources", "aiModels"]) {
    const list = raw[key];
    for (const x of Array.isArray(list) ? list : []) {
      const kinds = (x as { kinds?: unknown })?.kinds;
      if (!kinds || typeof kinds !== "object") continue;
      for (const [k, v] of Object.entries(kinds as Record<string, unknown>)) if (typeof v === "string" && v.trim() && !(k in out)) out[k] = v.trim();
    }
  }
  return out;
}

/** AI の結果の列（ジョブ ID の列は設定ファイルの aiResultSources の fields.jobId から。なければ編集で選んだときだけ）。 */
function columnsOf(columns: string[], given: AiOpts["cols"] = {}): ReturnType<typeof aiColumns> {
  const list = S.cfg?.raw?.aiResultSources;
  const names = (Array.isArray(list) ? list : []).map((x) => (x as { fields?: { jobId?: unknown } })?.fields?.jobId).filter((n) => typeof n === "string").map((n) => n.toUpperCase());
  return aiColumns(columns, { job: columns.find((c) => names.includes(c.toUpperCase())), ...given });
}

interface Computed {
  dets: ReturnType<typeof detectionsOf>;
  /** 同じモデルの前の実行で、数えない検出の数。 */
  earlier: number;
  /** 点検で自動継続の記録の場所にあって、正誤に数えない検出の数。 */
  left: number;
  truths: ReturnType<typeof truthsOf>["items"];
  skipped: ReturnType<typeof truthsOf>["skipped"] | null;
  ev: Evaluation | null;
  images: ImageRow[];
  trend: ModelTrend[];
  truthName: string;
  problem: string;
}

function compute(p: Panel, a: Answer, opts: AiOpts): Computed {
  const cols = columnsOf(a.columns, opts.cols);
  const earlier = earlierRuns(a.columns, a.rows as unknown[][], cols);
  const dets = detectionsOf(a.columns, a.rows as unknown[][], cols, opts.minScore, configKinds(), earlier);
  const truthName = truthData(opts, p.data);
  let truths: Computed["truths"] = [];
  let unlooked: Computed["truths"] = [];
  let skipped: Computed["skipped"] = null;
  let problem = "";
  if (!cols.image) problem = "画像 ID の列（IMAGE_ID）なし";
  if (truthName && dets.length) {
    try {
      const t = st.tryLocal(`SELECT * FROM ${quoteName(truthName)}`);
      const r = truthsOf(t.columns, t.rows as unknown[][], truthColumns(t.columns), new Set(dets.map((d) => d.image)));
      truths = r.items;
      unlooked = r.unlooked;
      skipped = r.skipped;
    } catch (e) {
      problem = `正解のデータ「${truthName}」の読み込みに失敗（${(e as Error).message}）`;
    }
  }
  const pairs = (d: typeof dets, t: typeof truths) => pairsOf(d, t, opts.iou, opts.near);
  const { kept, left } = judgeable(dets, truths, unlooked, opts.iou, opts.near);
  const ev = truthName && !problem ? match(kept, truths, pairs(kept, truths), opts.sameClass) : null;
  return {
    dets, earlier: earlier.size, left: left.length, truths, skipped, ev, images: byImage(kept, truths, ev, left),
    trend: truthName && !problem && cols.time ? trends(kept, truths, pairs, opts.sameClass, opts.bin) : [], truthName, problem,
  };
}

/** 表示の部品の本体（パネルのデータ = AI の検出。ほかのパネルの選択で絞った行）。 */
export function AiResultsView({ p, r, opts }: ViewProps) {
  const o = useMemo(() => aiOptsOf(opts), [opts]);
  if (!p.data) return <Note>AI の結果のデータなし（「編集…」で元のデータを選択。MIKAGE の外部 AI の結果（TBL_AI_RESULT）など）</Note>;
  if (r?.state === "error") return <Notice tone="bad">{r.error}</Notice>;
  if (!r?.answer) return <div className="flex h-full"><div className="m-auto"><Spinner /></div></div>;
  return <AiResultsBody p={p} a={r.answer} r={r} opts={o} />;
}

/** 表示の部品の見え方の編集欄。 */
export function AiResultsViewFields({ p, opts, setOpts, columns }: ViewFieldsProps) {
  return <AiResultsFields opts={aiOptsOf(opts)} set={(o) => setOpts({ ...o } as Record<string, unknown>)} self={p.data} columns={columns} />;
}

/** 設定ファイルの観測記録の表を読むデータ「観測記録」を足す（正解に使う。同じ問いのデータがあればそれ）。 */
function addTruthData(): void {
  const t = sql.tables.peek().find((x) => x.kind === "TBL_OBSERVATION");
  if (!t) return;
  const u = useData({ name: "観測記録", lang: "sql", text: `SELECT * FROM ${t.name}`, key: t.roles.id ?? "" });
  st.setDataDefs(u.data, st.layout.peek().links);
}

export function AiResultsBody({ p, a, r, opts }: { p: Panel; a: Answer; r?: st.PanelResult; opts: AiOpts }) {
  // 正解のデータが読み直されたら計算し直す
  const truthState = st.dataResults.value[truthData(opts, p.data)];
  const c = useMemo(() => compute(p, a, opts), [p, a, opts, truthState]);
  const [tab, setTab] = useState<AiTab>(opts.tab);
  return (
    <div className="aiResults flex h-full min-h-0 flex-col gap-1.5">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <ToggleGroup type="single" size="sm" variant="outline" value={tab} onValueChange={(v) => { if (v) setTab(v as AiTab); }} aria-label="表示方法">
          {AI_TABS.map(([k, label]) => <ToggleGroupItem key={k} value={k} className="h-6 px-2 text-xs">{label}</ToggleGroupItem>)}
        </ToggleGroup>
        <span className="aiSummary min-w-0 flex-1 text-xs text-muted-foreground">
          {c.ev ? summary(c.ev) : `検出 ${fmt(c.dets.length)}・画像 ${fmt(c.images.length)}`}
        </span>
      </div>
      {c.problem ? <Notice tone="warn" className="shrink-0">{c.problem}</Notice> : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "images" ? <ImagesTab p={p} r={r} c={c} /> : tab === "match" ? <MatchTab c={c} /> : <TrendTab c={c} opts={opts} />}
      </div>
      <Note className="shrink-0">
        {c.truthName
          ? `正解: データ「${c.truthName}」の観測記録 ${fmt(c.truths.length)} 件（検出のある画像の、在・不可でない・数量 1）・IoU ${opts.iou} 以上${opts.sameClass ? "・クラス整合" : ""}`
            + (c.skipped && Object.values(c.skipped).some(Boolean) ? `。除外: ${Object.entries(c.skipped).filter(([, n]) => n).map(([k, n]) => `${k} ${fmt(n)}`).join("・")}` : "")
            + (c.left ? `。点検で自動継続の記録の場所の検出 ${fmt(c.left)} 件は対象外` : "")
          : "正解（観測記録のデータ）なし: 照合なし（パネルの編集の「正解のデータ」で選択）"}
        {!c.truthName && opts.truth !== "-" && sql.tables.value.some((x) => x.kind === "TBL_OBSERVATION") ? (
          <Button id="aiAddTruth" variant="outline" size="sm" className="ml-2 h-6 px-2 text-xs" onClick={addTruthData}>観測記録のデータを追加</Button>
        ) : null}
        {c.earlier ? `。同じモデルの前の実行の検出 ${fmt(c.earlier)} 件は対象外` : ""}
        {r?.base ? `。全体 ${fmt(r.base.rows.length)} 件から絞り込み` : ""}
      </Note>
    </div>
  );
}

// ---- 画像ごと ----------------------------------------------------------------------------------------

/** 確信度の分布の小さな棒（0〜1 を 10 に）。 */
function ScoreBins({ bins }: { bins: number[] }) {
  const max = Math.max(1, ...bins);
  const w = 6;
  const h = 18;
  return (
    <svg width={bins.length * w} height={h} viewBox={`0 0 ${bins.length * w} ${h}`} role="img" aria-label={`確信度の分布: ${bins.map((n, i) => `${i / SCORE_BINS}〜 ${n}`).join("、")}`} className="block">
      <line x1={0} x2={bins.length * w} y1={h - 0.5} y2={h - 0.5} stroke="var(--border)" />
      <path d={bins.map((n, i) => (n ? `M${i * w + 1} ${h}v${-Math.max(2, (n / max) * (h - 2))}h${w - 2}V${h}Z` : "")).join("")} fill="var(--s1)" />
      <title>{bins.map((n, i) => (n ? `確信度 ${(i / SCORE_BINS).toFixed(1)}〜${((i + 1) / SCORE_BINS).toFixed(1)}: ${n} 件` : "")).filter(Boolean).join("\n")}</title>
    </svg>
  );
}

/** 画像の行の高さ（見えている行だけを作る。画像が数千枚あるとき、全部の行を持たない）。 */
const IMAGE_ROW_H = 23;

function ImagesTab({ p, r, c }: { p: Panel; r?: st.PanelResult; c: Computed }) {
  const scroller = useRef<HTMLDivElement>(null);
  const virtual = useVirtualizer({ count: c.images.length, getScrollElement: () => scroller.current, estimateSize: () => IMAGE_ROW_H, overscan: 12 });
  const marked = r?.marked;
  const clickable = Boolean(r?.dims?.length);
  if (!c.images.length) return <Note className="p-2">検出なし</Note>;
  const judged = Boolean(c.ev);
  const items = virtual.getVirtualItems();
  const pad = items.length ? [items[0].start, virtual.getTotalSize() - items[items.length - 1].end] : [0, 0];
  return (
    <div ref={scroller} className="h-full overflow-auto">
      <table className="aiImages w-full border-separate border-spacing-0 text-xs tabular-nums" aria-label="画像ごとの検出">
        <thead className="sticky top-0 z-10 bg-background text-muted-foreground">
          <tr>
            <th className="border-b px-1.5 py-1 text-left font-medium">画像 ID</th>
            <th className="border-b px-1.5 py-1 text-right font-medium">検出</th>
            <th className="border-b px-1.5 py-1 text-left font-medium" title="確信度 0〜1 を 0.1 ごとに">確信度の分布</th>
            <th className="border-b px-1.5 py-1 text-right font-medium">平均</th>
            {judged ? (
              <>
                <th className="border-b px-1.5 py-1 text-right font-medium">{TP}</th>
                <th className="border-b px-1.5 py-1 text-right font-medium">{FP}</th>
                <th className="border-b px-1.5 py-1 text-right font-medium">{FN}</th>
                <th className="border-b px-1.5 py-1 text-right font-medium">適合率</th>
                <th className="border-b px-1.5 py-1 text-right font-medium">再現率</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {pad[0] > 0 ? <tr aria-hidden style={{ height: pad[0] }} /> : null}
          {items.map((it) => {
            const row = c.images[it.index];
            const on = Boolean(marked?.size) && row.rows.some((i) => marked!.has(i));
            return (
              <tr key={row.image} data-image={row.image} style={{ height: IMAGE_ROW_H }} onClick={(e) => { if (clickable && row.rows.length) st.selectRows(p, row.rows, e.ctrlKey || e.metaKey || e.shiftKey); }}
                className={cn(clickable && "cursor-pointer hover:bg-accent/40", on && "bg-primary/10")}>
                <td className="max-w-56 overflow-hidden border-b px-1.5 py-0.5 text-ellipsis whitespace-nowrap" title={[row.image, row.models.join("・"), row.t !== null ? dayText(row.t) : ""].filter(Boolean).join("\n")}>{row.image}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{fmt(row.detections)}</td>
                <td className="border-b px-1.5 py-0.5"><ScoreBins bins={row.bins} /></td>
                <td className="border-b px-1.5 py-0.5 text-right">{numberText(row.meanScore, 2)}</td>
                {judged ? (
                  <>
                    <td className="border-b px-1.5 py-0.5 text-right">{fmt(row.tp)}</td>
                    <td className="border-b px-1.5 py-0.5 text-right" style={row.fp ? { color: JUDGE_COLORS[FP] } : undefined}>{fmt(row.fp)}</td>
                    <td className="border-b px-1.5 py-0.5 text-right" style={row.fn ? { color: JUDGE_COLORS[FN] } : undefined}>{fmt(row.fn)}</td>
                    <td className="border-b px-1.5 py-0.5 text-right">{numberText(row.tp + row.fp ? row.tp / (row.tp + row.fp) : null, 2)}</td>
                    <td className="border-b px-1.5 py-0.5 text-right">{numberText(row.truths ? (row.truths - row.fn) / row.truths : null, 2)}</td>
                  </>
                ) : null}
              </tr>
            );
          })}
          {pad[1] > 0 ? <tr aria-hidden style={{ height: pad[1] }} /> : null}
        </tbody>
      </table>
    </div>
  );
}

// ---- 照合 -------------------------------------------------------------------------------------------

/** PR カーブ（全体と、正解の多いクラス 4 つまで）。F1 のいちばん高い段に印。 */
function PrChart({ ev }: { ev: Evaluation }) {
  const lines: [string, PrPoint[], string][] = [["全体", ev.curve, "var(--s1)"]];
  ev.byClass.filter(([k, cnt]) => cnt.truths && ev.curves[k]?.length).slice(0, 4).forEach(([k], i) => lines.push([k, ev.curves[k], `var(--s${i + 2})`]));
  const W = 300;
  const H = 200;
  const m = { l: 34, r: 10, t: 8, b: 28 };
  const x = (v: number) => m.l + v * (W - m.l - m.r);
  const y = (v: number) => H - m.b - v * (H - m.t - m.b);
  const best = bestStep(ev.curve);
  const pts = (curve: PrPoint[]) => curve.flatMap((q) => {
    const rr = prRecall(q);
    const pp = prPrecision(q);
    return rr === null || pp === null ? [] : [[x(rr), y(pp), q] as const];
  });
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full max-w-[420px]" role="img" aria-label="PR カーブ（横: 再現率、縦: 適合率）">
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <g key={v}>
            <line x1={x(0)} x2={x(1)} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth={0.6} />
            <text x={m.l - 4} y={y(v) + 3} textAnchor="end" fontSize={8} fill="var(--muted-foreground)">{v}</text>
            <text x={x(v)} y={H - m.b + 10} textAnchor="middle" fontSize={8} fill="var(--muted-foreground)">{v}</text>
          </g>
        ))}
        <text x={(x(0) + x(1)) / 2} y={H - 4} textAnchor="middle" fontSize={9} fill="var(--muted-foreground)">再現率</text>
        <text x={9} y={(y(0) + y(1)) / 2} textAnchor="middle" fontSize={9} fill="var(--muted-foreground)" transform={`rotate(-90 9 ${(y(0) + y(1)) / 2})`}>適合率</text>
        {lines.map(([name, curve, color]) => {
          const ps = pts(curve);
          return (
            <g key={name} data-line={name}>
              {ps.length > 1 ? <polyline points={ps.map(([a, b]) => `${a},${b}`).join(" ")} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" /> : null}
              {ps.map(([a, b, q], i) => (
                <circle key={i} cx={a} cy={b} r={ps.length > 1 ? 2 : 4} fill={color} stroke="var(--background)" strokeWidth={ps.length > 1 ? 0 : 1.5}>
                  <title>{`${name}: 確信度 ${numberText(q.score, 2)} 以上 → 適合率 ${numberText(prPrecision(q))}・再現率 ${numberText(prRecall(q))}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
        {best && prRecall(best) !== null && prPrecision(best) !== null ? (
          <circle cx={x(prRecall(best)!)} cy={y(prPrecision(best)!)} r={6} fill="none" stroke="var(--foreground)" strokeWidth={1.5}>
            <title>{`F1 最大: 確信度 ${numberText(best.score, 2)} 以上（F1 ${numberText(f1Of(prPrecision(best), prRecall(best)))}）`}</title>
          </circle>
        ) : null}
      </svg>
      <figcaption className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        {lines.map(([name, , color]) => <span key={name} className="inline-flex items-center gap-1"><span className="inline-block size-2.5 rounded-full" style={{ background: color }} />{name}</span>)}
        {best ? <span>○ F1 最大（確信度 {numberText(best.score, 2)} 以上）</span> : null}
      </figcaption>
    </figure>
  );
}

function MatchTab({ c }: { c: Computed }) {
  if (!c.ev) return <Note className="p-2">正解（観測記録のデータ）を選択すると、正検出・誤検出・見落としと適合率・再現率・F1 を表示</Note>;
  const ev = c.ev;
  const rows: [string, typeof ev.total][] = [["（全体）", ev.total], ...ev.byClass];
  return (
    <div className="flex flex-wrap items-start gap-3 p-0.5">
      <table className="aiClasses border-separate border-spacing-0 text-xs tabular-nums" aria-label="クラスごとの照合">
        <thead className="text-muted-foreground">
          <tr>
            {["クラス", "正解", "検出", TP, FP, FN, "適合率", "再現率", "F1", "平均 IoU", "AP"].map((h, i) => (
              <th key={h} className={cn("border-b px-1.5 py-1 font-medium", i ? "text-right" : "text-left")}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, cnt], i) => {
            const pr = precisionOf(cnt);
            const rc = recallOf(cnt);
            return (
              <tr key={k} className={cn(!i && "font-semibold")}>
                <td className="max-w-48 overflow-hidden border-b px-1.5 py-0.5 text-ellipsis whitespace-nowrap" title={k}>{k}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{fmt(cnt.truths)}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{fmt(cnt.detections)}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{fmt(cnt.tp)}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{fmt(cnt.detections - cnt.tp)}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{fmt(cnt.truths - cnt.found)}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{numberText(pr)}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{numberText(rc)}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{numberText(f1Of(pr, rc))}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{numberText(meanIou(cnt))}</td>
                <td className="border-b px-1.5 py-0.5 text-right">{numberText(cnt.ap)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {ev.curve.length ? <div className="min-w-[240px] flex-1"><PrChart ev={ev} /></div> : <Note className="p-2">確信度の列なし: PR カーブなし</Note>}
      {ev.unscored ? <Note className="basis-full">確信度のない検出 {fmt(ev.unscored)} 件は PR カーブの対象外</Note> : null}
    </div>
  );
}

// ---- モデルの推移 -------------------------------------------------------------------------------------

const TREND_LINES: [string, string, (q: ModelTrend["points"][number]) => number | null][] = [
  ["適合率", "var(--s1)", (q) => (q.detections ? q.tp / q.detections : null)],
  ["再現率", "var(--s2)", (q) => (q.truths ? q.found / q.truths : null)],
  ["F1", "var(--s3)", (q) => f1Of(q.detections ? q.tp / q.detections : null, q.truths ? q.found / q.truths : null)],
];

function TrendChart({ m }: { m: ModelTrend }) {
  const W = 420;
  const H = 180;
  const g = { l: 30, r: 46, t: 8, b: 30 };
  const n = m.points.length;
  const x = (i: number) => g.l + (n <= 1 ? (W - g.l - g.r) / 2 : (i / (n - 1)) * (W - g.l - g.r));
  const y = (v: number) => H - g.b - v * (H - g.t - g.b);
  const every = Math.max(1, Math.ceil(n / 6));
  // 線の端の名前: 重なれば上下にずらす（11 px ずつ）
  const ends = TREND_LINES.map(([name, , val]) => {
    let k = n - 1;
    while (k >= 0 && val(m.points[k]) === null) k--;
    return k < 0 ? null : { name, x: x(k), y: y(val(m.points[k]) as number) };
  });
  const placed = ends.filter((e): e is NonNullable<typeof e> => e !== null).sort((a, b) => a.y - b.y);
  for (let i = 1; i < placed.length; i++) if (placed[i].y - placed[i - 1].y < 11) placed[i].y = placed[i - 1].y + 11;
  const labelY = new Map(placed.map((e) => [e.name, e.y]));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block w-full max-w-[560px]" role="img" aria-label={`${m.model} の適合率・再現率・F1 の推移`}>
      {[0, 0.5, 1].map((v) => (
        <g key={v}>
          <line x1={g.l} x2={W - g.r} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth={0.6} />
          <text x={g.l - 4} y={y(v) + 3} textAnchor="end" fontSize={9} fill="var(--muted-foreground)">{v}</text>
        </g>
      ))}
      {m.points.map((q, i) => (i % every === 0 || i === n - 1 ? <text key={q.at} x={x(i)} y={H - g.b + 12} textAnchor="middle" fontSize={9} fill="var(--muted-foreground)">{q.at.slice(5)}</text> : null))}
      {TREND_LINES.map(([name, color, val]) => {
        const ps = m.points.flatMap((q, i) => {
          const v = val(q);
          return v === null ? [] : [[x(i), y(v), q, v] as const];
        });
        const last = ps[ps.length - 1];
        return (
          <g key={name} data-line={name}>
            {ps.length > 1 ? <polyline points={ps.map(([a, b]) => `${a},${b}`).join(" ")} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" /> : null}
            {ps.map(([a, b, q, v]) => (
              <circle key={q.at} cx={a} cy={b} r={ps.length > 1 ? 2.5 : 4} fill={color} stroke="var(--background)" strokeWidth={1}>
                <title>{`${q.at}〜 ${name} ${numberText(v)}（検出 ${q.detections}・正解 ${q.truths}・${TP} ${q.tp}）`}</title>
              </circle>
            ))}
            {last ? <text x={last[0] + 6} y={(labelY.get(name) ?? last[1]) + 3} fontSize={9} fill="var(--foreground)">{name}</text> : null}
          </g>
        );
      })}
    </svg>
  );
}

function TrendTab({ c, opts }: { c: Computed; opts: AiOpts }) {
  const [model, setModel] = useState("");
  if (!c.ev) return <Note className="p-2">正解（観測記録のデータ）を選択すると、モデルごとの適合率・再現率・F1 の推移を表示</Note>;
  if (!c.trend.length) return <Note className="p-2">検出日時の列なし: 推移なし</Note>;
  const m = c.trend.find((x) => x.model === model) ?? c.trend[0];
  const pr = precisionOf(m.total);
  const rc = recallOf(m.total);
  return (
    <div className="flex flex-col gap-1 p-0.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {c.trend.length > 1 ? (
          <NativeSelect size="sm" value={m.model} aria-label="モデル" onChange={(e) => setModel(e.target.value)}>
            {c.trend.map((x) => <NativeSelectOption key={x.model} value={x.model}>{x.model}</NativeSelectOption>)}
          </NativeSelect>
        ) : <b>{m.model}</b>}
        <span className="text-muted-foreground">
          {opts.bin === "day" ? "日ごと" : opts.bin === "month" ? "月ごと" : "週ごと"}・検出 {fmt(m.total.detections)}・適合率 {numberText(pr)}・再現率 {numberText(rc)}・F1 {numberText(f1Of(pr, rc))}
        </span>
      </div>
      <TrendChart m={m} />
      <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {TREND_LINES.map(([name, color]) => <span key={name} className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-3" style={{ background: color }} />{name}</span>)}
        <span>区切りは画像の最初の検出日時</span>
      </div>
    </div>
  );
}

// ---- 見え方の編集 -------------------------------------------------------------------------------------

/** パネルの編集の欄（正解のデータ・IoU・点の距離・クラス整合・確信度の下限・推移の区切り・はじめのタブ・列）。 */
export function AiResultsFields({ opts, set, self, columns }: { opts: AiOpts; set: (o: AiOpts) => void; self: string; columns: string[] }) {
  const names = st.layout.value.data.map((d) => d.name).filter((n) => n !== self);
  const auto = truthData({ ...opts, truth: "" }, self);
  const guessed = columnsOf(columns);
  return (
    <>
      <FieldRow label="正解のデータ" note="観測記録を読み込むデータ。検出のある画像の記録（在・不可でない・数量 1）を正解として使用">
        <NativeSelect size="sm" value={opts.truth} aria-label="正解のデータ" onChange={(e) => set({ ...opts, truth: e.target.value })}>
          <NativeSelectOption value="">自動{auto ? `（${auto}）` : "（観測記録のデータなし）"}</NativeSelectOption>
          <NativeSelectOption value="-">照合しない</NativeSelectOption>
          {names.map((n) => <NativeSelectOption key={n} value={n}>{n}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="重なり" note="枠どうしは IoU がこの値以上、点（外形のない記録）は枠の中、点どうしはこの距離以内の場合に同じものとみなす">
        <InlineField label="IoU"><Num value={opts.iou} min={0.05} max={0.95} step="0.05" label="IoU のしきい値" onChange={(v) => set({ ...opts, iou: v })} onEmpty={() => set({ ...opts, iou: 0.5 })} /></InlineField>
        <InlineField label="点どうし（m）"><Num value={opts.near} max={1000} step="1" label="点どうしの距離" onChange={(v) => set({ ...opts, near: v })} onEmpty={() => set({ ...opts, near: 10 })} /></InlineField>
      </FieldRow>
      <FieldRow label="クラス">
        <Check checked={opts.sameClass} onChange={(v) => set({ ...opts, sameClass: v })}>クラス整合（同じクラスか上位のクラスのみ一致。AI「船舶」と記録「船舶 &gt; 貨物船」は一致）</Check>
      </FieldRow>
      <FieldRow label="確信度の下限" note="この値より低い検出は対象外（0 はすべて）">
        <Num value={opts.minScore} max={1} step="0.05" label="確信度の下限" onChange={(v) => set({ ...opts, minScore: v })} onEmpty={() => set({ ...opts, minScore: 0 })} />
      </FieldRow>
      <FieldRow label="推移の区切り">
        <NativeSelect size="sm" value={opts.bin} aria-label="推移の区切り" onChange={(e) => set({ ...opts, bin: e.target.value as AiOpts["bin"] })}>
          {TREND_BINS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        <InlineField label="初期の表示方法">
          <NativeSelect size="sm" value={opts.tab} aria-label="初期の表示方法" onChange={(e) => set({ ...opts, tab: e.target.value as AiTab })}>
            {AI_TABS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
      </FieldRow>
      {columns.length ? (
        <FieldRow label="列" note="自動は MIKAGE の外部 AI の結果（TBL_AI_RESULT）の属性名。ジョブ ID（自動は設定ファイルの fields.jobId）があると、同じ画像・同じモデルは最新の実行の検出だけで数える">
          {AI_ROLES.filter((k) => k !== "id").map((k) => (
            <InlineField key={k} label={AI_ROLE_LABEL[k]}>
              <NativeSelect size="sm" value={opts.cols?.[k] ?? ""} aria-label={`${AI_ROLE_LABEL[k]}の列`}
                onChange={(e) => {
                  const cols = { ...opts.cols };
                  if (e.target.value) cols[k] = e.target.value;
                  else delete cols[k];
                  set({ ...opts, cols });
                }}>
                <NativeSelectOption value="">自動{guessed[k] ? `（${guessed[k]}）` : "（なし）"}</NativeSelectOption>
                {columns.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
              </NativeSelect>
            </InlineField>
          ))}
        </FieldRow>
      ) : null}
    </>
  );
}
