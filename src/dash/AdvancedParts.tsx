// 第 4 弾（高度 10）の画面の部品: 知らせの帯・時刻の帯と再生・ドリルのパンくず・ドリルスルーの戻る・前の期間と比べる・全体を書き出す。
import { useEffect, useMemo, useState } from "react";
import { ArrowLeftIcon, ChevronRightIcon, DownloadIcon, PauseIcon, PlayIcon, SkipBackIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/app";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { status } from "../core/esri.js";
import { cellText } from "../sql/csv";
import { chartFromNote, chartToNote } from "../notes/note";
import { autoSpec } from "../ui/sql/chart-model";
import type { Answer } from "../ui/sql/state";
import { type Panel, KIND_LABEL } from "./model";
import { changeOf, changeText, compareName, mergeCompare } from "./compare";
import { facetAt } from "./facet";
import { periodLabel } from "./period";
import { stepIndex, stepPeriod, stepText, timeSteps } from "./timebar";
import { boardPng, boardPptx, type BoardSource } from "./board-export";
import { reportOpen } from "./ReportDialog";
import { fmtDigits, numOf } from "./values";
import { panelTitle } from "./PanelExtras";
import { metricDigits, metricUnit } from "./Panels";
import * as st from "./state";
import * as used from "./used";

// ---- 知らせ ------------------------------------------------------------------------------------------

/** 当たった知らせの帯（画面の上）と、タブの題の印。押すとそのパネルへ。 */
export function AlertBanner() {
  const f = st.fired.value;
  const sig = JSON.stringify(f.map((x) => [x.rule.id, x.text]));
  const [hidden, setHidden] = useState("");
  useEffect(() => {
    if (!f.length) return;
    const was = document.title;
    document.title = `⚠ ${was.replace(/^⚠ /, "")}`;
    return () => { document.title = was.replace(/^⚠ /, ""); };
  }, [sig, f.length]);
  if (!f.length || hidden === sig) return null;
  const bad = f.some((x) => x.rule.level === "bad");
  const go = (id: string) => {
    const el = document.querySelector<HTMLElement>(`.dashGrid section[data-panel="${CSS.escape(id)}"], .dashGrid section[data-shown="${CSS.escape(id)}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    el?.focus?.();
  };
  return (
    <div role="alert" className={cn("dashAlerts flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-1.5 text-xs",
      bad ? "bg-destructive/10 text-destructive" : "bg-amber-100 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100")}>
      <TriangleAlertIcon className="size-4 shrink-0" aria-hidden />
      <span className="font-semibold">知らせ</span>
      {f.map((x) => (
        <button key={x.rule.id} type="button" className="alertItem rounded-sm px-1 underline-offset-2 hover:underline" onClick={() => go(x.rule.panel)}>{x.text}</button>
      ))}
      <span className="flex-1" />
      <Button variant="ghost" size="icon-xs" aria-label="知らせを閉じる（次に変わるまで）" title="閉じる（知らせが変わればまた出す）" onClick={() => setHidden(sig)}><XIcon /></Button>
    </div>
  );
}

// ---- 時刻の帯と再生 ------------------------------------------------------------------------------------

/** 時刻の帯: データの日時の範囲を 1 日（1 週・1 か月）ずつのこまにして、▶ で期間を進める。 */
export function TimeBar() {
  const tb = st.layout.value.timebar;
  const dr = st.dataResults.value;
  const data = st.layout.value.data;
  const ext = useMemo(() => (tb ? st.timeExtent() : null), [tb, dr, data]);
  const steps = useMemo(() => (ext && tb ? timeSteps(ext[0], ext[1], tb.step) : []), [ext, tb]);
  const v = st.period.value;
  const [playing, setPlaying] = useState(false);
  const cum = tb?.cumulative ?? false;
  const at = stepIndex(steps, v, cum);
  useEffect(() => {
    if (!playing || !tb || !steps.length) return;
    const t = window.setInterval(() => {
      const i = stepIndex(steps, st.period.peek(), cum);
      if (i >= steps.length - 1) {
        setPlaying(false);
        return;
      }
      st.setPeriod(stepPeriod(steps, i + 1, cum));
    }, tb.ms);
    return () => window.clearInterval(t);
  }, [playing, steps, tb, cum]);
  // 編集を始めた・ダッシュボードを替えたら止める
  useEffect(() => { if (st.editing.value) setPlaying(false); }, [st.editing.value]);
  if (!tb) return null;
  if (!steps.length) {
    return (
      <div className="dashTime flex items-center gap-2 border-b bg-muted/40 px-4 py-1.5 text-xs">
        <span className="font-semibold text-muted-foreground">時刻</span>
        <Note>{data.length ? "日時の列のあるデータなし（読み込み中か、「データ…」で期間の列を指定）" : "データ（「データ…」で追加）の日時で動かす"}</Note>
      </div>
    );
  }
  const all = () => {
    setPlaying(false);
    st.setPeriod(st.layout.peek().period ? "all" : "");
  };
  const start = () => {
    if (at < 0 || at >= steps.length - 1) st.setPeriod(stepPeriod(steps, 0, cum));
    setPlaying(true);
  };
  const shown = at >= 0 ? steps[at] : null;
  return (
    <div className="dashTime flex flex-wrap items-center gap-x-2 gap-y-1 border-b bg-muted/40 px-4 py-1.5 text-xs" role="group" aria-label="時刻の帯">
      <span className="font-semibold text-muted-foreground">時刻</span>
      <Button variant="ghost" size="icon-xs" aria-label="はじめのこまへ" title="はじめへ" onClick={() => { setPlaying(false); st.setPeriod(stepPeriod(steps, 0, cum)); }}><SkipBackIcon /></Button>
      {playing
        ? <Button variant="default" size="icon-xs" aria-label="止める" title="止める" onClick={() => setPlaying(false)}><PauseIcon /></Button>
        : <Button variant="outline" size="icon-xs" aria-label="再生" title={`再生（${tb.step === "day" ? "1 日" : tb.step === "week" ? "1 週" : "1 か月"}ずつ進める）`} onClick={start}><PlayIcon /></Button>}
      <input type="range" className="timeRange h-1.5 min-w-40 flex-1 cursor-pointer accent-primary" min={0} max={steps.length - 1} step={1} value={at >= 0 ? at : steps.length - 1}
        aria-label="時刻" aria-valuetext={shown ? stepText(shown, tb.step) : "すべての期間"}
        onChange={(e) => { setPlaying(false); st.setPeriod(stepPeriod(steps, Number(e.target.value), cum)); }} />
      <span className="timeNow min-w-36 font-medium tabular-nums">{shown ? `${cum ? `${steps[0][0]} 〜 ` : ""}${stepText(shown, tb.step)}` : v && v !== "all" ? periodLabel(v) : "すべての期間"}</span>
      <Button variant={at < 0 && (!v || v === "all") ? "default" : "outline"} size="xs" onClick={all}>すべて</Button>
    </div>
  );
}

// ---- ドリルダウン・ドリルスルー ------------------------------------------------------------------------------

/** ドリルスルーで開いたとき、元のダッシュボードに戻る。 */
export function BackButton() {
  const s = st.backStack.value;
  const last = s[s.length - 1];
  if (!last || st.editing.value) return null;
  return <Button variant="outline" size="sm" className="backThrough" onClick={() => void st.goBack()} title={`押した値で開く前の「${last.title}」に戻る`}><ArrowLeftIcon />「{last.title}」に戻る</Button>;
}

/** ドリルダウンのパンくず（全体 › 2026 年 › 11 月）。押すとその段に戻る。 */
export function DrillCrumbs({ p }: { p: Panel }) {
  const path = st.drills.value[p.id] ?? [];
  if (!path.length) return null;
  return (
    <nav aria-label="ドリルダウンの段" className="drillCrumbs flex min-w-0 flex-wrap items-center gap-0.5 pb-1 text-[11px]">
      {[{ label: "全体" }, ...path].map((s, i) => (
        <span key={i} className="inline-flex items-center gap-0.5">
          {i ? <ChevronRightIcon className="size-3 text-muted-foreground" aria-hidden /> : null}
          {i < path.length
            ? <button type="button" className="rounded-sm px-1 text-primary hover:underline" onClick={() => st.drillTo(p, i)}>{s.label}</button>
            : <span className="px-1 font-semibold">{s.label}</span>}
        </span>
      ))}
    </nav>
  );
}

// ---- 前の期間と比べる ------------------------------------------------------------------------------------

/** 数値・ゲージの下の「前の年 120 → ▲ 12（+10.0%）」。 */
export function CompareLine({ p, a, r }: { p: Panel; a: Answer; r: st.PanelResult }) {
  const prev = r.prev;
  if (!prev) return null;
  if ("why" in prev) return <Note className="compareLine shrink-0 pt-0.5 text-center text-[11px]">{compareName(prev.how)}: {prev.why}</Note>;
  const col = p.kind === "gauge" ? p.gauge?.value ?? "" : p.number?.value ?? "";
  const pick = (x: Answer) => (col ? (x.columns.indexOf(col) >= 0 ? x.rows[0]?.[x.columns.indexOf(col)] ?? null : null) : x.rows.length);
  const factor = p.kind === "gauge" ? p.gauge?.factor ?? 1 : p.number?.factor ?? 1;
  const digits = metricDigits(p, p.kind === "gauge" ? p.gauge?.digits : p.number?.digits);
  const scaled = (v: SqlValue | number) => { const n = numOf(v); return n === null ? null : n * factor; };
  const c = changeOf(scaled(pick(a)), scaled(pick(prev.answer)));
  const unit = (p.kind === "gauge" ? p.gauge?.unit : p.number?.unit) || metricUnit(p);
  const fmt = (v: number) => `${fmtDigits(v, digits)}${unit ? ` ${unit}` : ""}`;
  const span = `${prev.range[0]}〜${prev.range[1]}`;
  return (
    <div className={cn("compareLine shrink-0 pt-0.5 text-center text-[11px] tabular-nums", c && c.diff > 0 ? "text-emerald-700 dark:text-emerald-400" : c && c.diff < 0 ? "text-rose-700 dark:text-rose-400" : "text-muted-foreground")}
      title={`${compareName(prev.how)}（${span}）と比べて`}>
      {c ? `${compareName(prev.how)} ${fmt(c.before)} → ${changeText(c, (v) => fmtDigits(v, digits))}` : `${compareName(prev.how)}: 値なし`}
    </div>
  );
}

/** グラフ・表に前の期間の値を並べた形（比べないときはそのまま）。 */
export function compareView(p: Panel, a: Answer, r: st.PanelResult): { p: Panel; a: Answer; note: string } {
  const prev = r.prev;
  if (!prev || (p.kind !== "chart" && p.kind !== "table")) return { p, a, note: "" };
  if ("why" in prev) return { p, a, note: `${compareName(prev.how)}: ${prev.why}` };
  const spec = (p.chart ? chartFromNote(p.chart, a.columns) : null) ?? autoSpec(a.columns, a.rows);
  if (p.kind === "chart" && (spec.color >= 0 || spec.kind === "scatter" || spec.kind === "hist" || spec.kind === "heat")) {
    return { p, a, note: `${compareName(prev.how)}: 色分け・散布図・ヒストグラム・ヒートでは不可` };
  }
  const values = p.kind === "chart"
    ? spec.ys.filter((i) => i >= 0).map((i) => a.columns[i])
    : a.columns.filter((_c, i) => a.rows.some((row) => typeof row[i] === "number"));
  // 分けて並べるグラフは、項目と分ける列の 2 列で合わせる
  const facet = p.kind === "chart" ? facetAt(p.facet, a.columns, spec) : -1;
  if (facet > 1) return { p, a, note: `${compareName(prev.how)}: 分ける列が結果の 2 列目でないと不可` };
  const keys = p.kind === "chart" ? (facet === 1 ? 2 : 1) : Math.max(1, a.columns.findIndex((_c, i) => a.rows.some((row) => typeof row[i] === "number")));
  if (!values.length) return { p, a, note: "" };
  const m = mergeCompare(a.columns, a.rows, prev.answer, keys, values, prev.how, prev.shift);
  const merged: Answer = { ...a, columns: m.columns, rows: m.rows };
  if (p.kind === "table") return { p, a: merged, note: "" };
  const note = chartToNote({ ...spec, ys: [...spec.ys, ...m.added.map((c) => m.columns.indexOf(c))] }, m.columns);
  return { p: { ...p, chart: { ...note, ...(p.chart?.colors ? { colors: p.chart.colors } : {}), ...(p.chart?.legend ? { legend: p.chart.legend } : {}), ...(p.chart?.opts ? { opts: p.chart.opts } : {}) } }, a: merged, note: "" };
}

// ---- 全体を書き出す ------------------------------------------------------------------------------------

function boardSource(): BoardSource | null {
  const it = st.item.peek();
  const grid = document.querySelector<HTMLElement>(".dashGrid");
  if (!it || !grid) return null;
  const l = st.layout.peek();
  const own = new Set(l.panels.flatMap((p) => (p.kind === "selector" && p.selector?.param ? [p.selector.param] : [])));
  const values = Object.fromEntries(Object.entries(st.values.peek()).filter(([k, v]) => v && !own.has(k)));
  const extra: string[] = [];
  const per = st.period.peek();
  if (per && per !== "all") extra.push(`期間: ${periodLabel(per)}`);
  for (const p of l.panels) {
    const path = st.drills.peek()[p.id];
    if (path?.length) extra.push(`${p.title || KIND_LABEL[p.kind]}: ${path.map((s) => s.label).join(" › ")}`);
  }
  // 条件のパネルの値も条件として
  for (const p of l.panels) {
    if (p.kind !== "selector") continue;
    const sel = st.selections.peek().find((x) => x.panel === p.id);
    if (sel) extra.push(`${p.title || p.selector?.column || "条件"}: ${sel.label}`);
  }
  const selections = st.selections.peek().filter((x) => l.panels.find((p) => p.id === x.panel)?.kind !== "selector").map((x) => x.label);
  const answers = Object.fromEntries(Object.entries(st.results.peek()).map(([id, r]) => [id, r.answer ? { columns: r.answer.columns, rows: r.answer.rows } : undefined]));
  return { state: { title: it.title, values, selections, extra }, panels: l.panels, answers, titleOf: panelTitle, grid, source: used.boardSource() };
}

/** 「書き出す」: 全体の画像（PNG）と PowerPoint（全体 1 枚とパネルごと 1 枚）。条件と時刻を書き込む。 */
export function ExportMenu() {
  const [busy, setBusy] = useState(false);
  const run = async (what: "png" | "pptx") => {
    const src = boardSource();
    if (!src) return;
    setBusy(true);
    st.maximized.value = null;
    try {
      if (what === "png") {
        await boardPng(src);
        status("全体を画像（PNG）で保存");
      } else {
        const { slides } = await boardPptx(src);
        status(`PowerPoint で保存（${slides} 枚）`);
      }
    } catch (e) {
      status(`書き出しに失敗: ${(e as Error).message}`, "warn");
    } finally {
      setBusy(false);
    }
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button id="dashExport" variant="outline" size="sm" disabled={busy}><DownloadIcon className={cn(busy && "animate-pulse")} />書き出す</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void run("png")}>全体を画像（PNG）</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run("pptx")}>PowerPoint（全体 1 枚とパネルごと 1 枚）</DropdownMenuItem>
        <DropdownMenuItem id="dashReport" onSelect={() => { reportOpen.value = true; }}
          title="期間・分類・確度の観測記録を 1 ページに（MIKAGE の観測記録の報告書と同じ形）。HTML で保存、または印刷（PDF）">観測記録の報告書（HTML・PDF）…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 値の文字（押した値の名前など）。 */
export const valueLabel = (v: unknown) => (v === null || v === undefined || v === "" ? "（空）" : cellText(v as SqlValue));
