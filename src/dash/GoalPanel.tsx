// 目標・見通しのパネル（第 4 弾）: 年間上限・目標に対する今の位置と、期末の見通し（直線・去年の伸び方）。
// 上に今の累計と目標・見通しの文、下に累計の線（実線）・見通し（点線）・目標の線・去年（薄い線）。
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import type { EChartsType } from "../chart/echarts";
import { openChart, palette } from "../ui/sql/Chart";
import { sharpness, useLook } from "../core/look";
import { dayText } from "../core/zone";
import type { Answer } from "../ui/sql/state";
import { type Panel } from "./model";
import { type Goal, goalDigits, goalWords, newGoal } from "./forecast";
import { goalFor } from "./alerts";
import { fmtDigits } from "./values";
import * as st from "./state";

const TONE: Record<string, string> = { good: "text-emerald-700 dark:text-emerald-400", warn: "text-amber-700 dark:text-amber-400", bad: "text-destructive" };

export function GoalBody({ p, a }: { p: Panel; a: Answer }) {
  const spec = p.goal ?? newGoal();
  const now = st.lastRun.value ?? Date.now();
  const { goal, problem } = goalFor(spec, a, now);
  if (!goal) return <Note className="m-auto text-center">{problem}</Note>;
  const words = goalWords(goal, spec);
  const digits = goalDigits(spec);
  const unit = spec.unit ? ` ${spec.unit}` : "";
  const pct = goal.target ? Math.round((goal.actual / goal.target) * 100) : null;
  return (
    <div className="goal flex h-full min-h-0 flex-col gap-1 [container-type:size]">
      <div className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="number text-[clamp(1rem,14cqh,1.75rem)] leading-tight font-semibold tabular-nums">{fmtDigits(goal.actual, digits)}{unit}</span>
        {goal.target !== null ? <span className="text-xs text-muted-foreground tabular-nums">{spec.kind === "limit" ? "上限" : "目標"} {fmtDigits(goal.target, digits)}{unit}{pct !== null ? `（${pct}%）` : ""}</span> : null}
        {goal.projected !== null ? <span className="text-xs text-muted-foreground tabular-nums">{goal.endName}の見通し {fmtDigits(goal.projected, digits)}{unit}</span> : null}
      </div>
      <div className={cn("goalWords shrink-0 text-xs font-medium", TONE[words.tone])}>{words.text}</div>
      <div className="min-h-0 flex-1"><GoalChart goal={goal} digits={digits} unit={spec.unit} limit={spec.kind === "limit"} /></div>
    </div>
  );
}

function GoalChart({ goal, digits, unit, limit }: { goal: Goal; digits: number | null; unit: string; limit: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const now = useLook();
  const sharp = sharpness(now.scale);
  useEffect(() => {
    if (!box.current) return;
    const c = openChart(box.current, now.scale);
    chart.current = c.chart;
    return () => { c.close(); chart.current = null; };
  }, [sharp]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const c = palette(now.tokens);
    const fmt = (v: number) => `${fmtDigits(v, digits)}${unit ? ` ${unit}` : ""}`;
    const line = c.series[0];
    const target = goal.target;
    const bad = c.bad ?? "#d92d20";
    // 期間の後半は「今日」が右に来るので、目標の文字は左に（重ねない）
    const late = goal.now - goal.start > (goal.end - goal.start) / 2;
    chart.current?.setOption({
      animation: false,
      textStyle: { fontFamily: c.font, color: c.ink },
      grid: { left: 8, right: 12, top: 18, bottom: 4, containLabel: true },
      tooltip: { trigger: "axis", valueFormatter: (v: unknown) => (typeof v === "number" ? fmt(v) : "—"), axisPointer: { type: "line" } },
      xAxis: {
        type: "time", min: goal.start, max: goal.end, axisLine: { lineStyle: { color: c.grid } }, splitLine: { show: false },
        axisLabel: { color: c.muted, hideOverlap: true, formatter: (v: number) => dayText(v).slice(5).replace("-", "/") },
      },
      yAxis: { type: "value", min: 0, splitNumber: 3, ...(digits === 0 ? { minInterval: 1 } : {}), splitLine: { lineStyle: { color: c.grid } }, axisLabel: { color: c.muted, hideOverlap: true, formatter: (v: number) => fmtDigits(v, digits) } },
      series: [
        ...(goal.lastYear.length ? [{ name: "去年", type: "line", data: goal.lastYear, showSymbol: false, lineStyle: { width: 1.5, color: c.muted, opacity: 0.6 }, itemStyle: { color: c.muted }, z: 1 }] : []),
        { name: "累計", type: "line", data: goal.path, showSymbol: false, lineStyle: { width: 2.5, color: line }, itemStyle: { color: line }, areaStyle: { color: line, opacity: 0.08 }, z: 3 },
        ...(goal.ahead.length ? [{ name: "見通し", type: "line", data: goal.ahead, showSymbol: false, lineStyle: { width: 2, type: "dashed", color: line }, itemStyle: { color: line }, z: 2 }] : []),
        ...(target !== null ? [{
          // 目標の線は軸の範囲に入らないので、見えない点を 1 つ置いて軸を目標まで広げる
          name: limit ? "上限" : "目標", type: "line", data: [[goal.end, target]], symbol: "none", tooltip: { show: false }, silent: true,
          markLine: { symbol: "none", label: { formatter: `${limit ? "上限" : "目標"} ${fmt(target)}`, position: late ? "insideStartTop" : "insideEndTop", color: limit ? bad : c.ink, fontSize: 11 },
            lineStyle: { color: limit ? bad : c.ink, type: "solid", width: 1.5, opacity: 0.8 }, data: [{ yAxis: target }] },
        }] : []),
        {
          name: "今日", type: "line", data: [], silent: true,
          markLine: { symbol: "none", label: { formatter: "今日", position: "end", distance: 3, color: c.muted, fontSize: 10 }, lineStyle: { color: c.muted, type: "dotted", width: 1 }, data: [{ xAxis: goal.now }] },
        },
      ],
    }, true);
  }, [goal, digits, unit, limit, now.key, sharp]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div ref={box} className="goalChart size-full min-h-16" role="img" aria-label="累計と見通しのグラフ" />;
}
