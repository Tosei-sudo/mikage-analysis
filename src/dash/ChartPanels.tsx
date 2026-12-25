// ECharts で描くパネルの中身（ゲージ・グラフ）。はじめて出すときに読む（DashView.tsx の later）。
import { useEffect, useMemo, useRef, useState } from "react";
import { Note } from "@/components/app";
import type { EChartsType } from "../chart/echarts";
import { sharpness, useLook } from "../core/look";
import { chartFromNote } from "../notes/note";
import { Chart, autoSpec, build, markKeys, openChart, palette } from "../ui/sql/Chart";
import type { Answer } from "../ui/sql/state";
import { NONE, pickedRows, useLooks } from "./map-inputs";
import { type GaugeSpec, type Panel, newGauge } from "./model";
import { metricDigits, metricUnit, pickRow } from "./Panels";
import { markColor, ruleLooks } from "./rules";
import { rowObjects } from "./script";
import * as st from "./state";
import { ValueMenu, useValueMenu } from "./ValueMenu";
import { bandColor, fmtDigits, gaugeMax, numOf } from "./values";

// ---- ゲージ ----------------------------------------------------------------------------------------

export function GaugeBody({ p, a }: { p: Panel; a: Answer }) {
  const { tokens } = useLook();
  const g = p.gauge ?? newGauge();
  const vi = g.value ? a.columns.indexOf(g.value) : -1;
  const raw = g.value ? (vi >= 0 ? a.rows[0]?.[vi] ?? null : null) : a.rows.length;
  const n = numOf(raw);
  const v = n === null ? null : n * g.factor;
  const max = gaugeMax(g, a.columns, a.rows[0]);
  const unit = g.unit || metricUnit(p);
  const digits = metricDigits(p, g.digits);
  const lo = g.min;
  const hi = max > lo ? max : lo + 1;
  const text = v === null ? (g.value && vi < 0 ? `列「${g.value}」なし` : "—") : `${fmtDigits(v, digits)}${unit ? ` ${unit}` : ""}`;
  const share = v === null ? 0 : Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  const col = (v !== null ? bandColor(g, v) : null) ?? palette(tokens).series[0];
  if (g.style === "bar") {
    return (
      <div className="gauge flex h-full min-h-0 flex-col justify-center gap-1.5 px-1 [container-type:size]">
        <div className="flex items-baseline justify-between gap-2">
          <span className="number text-[clamp(1rem,30cqh,1.75rem)] font-semibold tabular-nums" style={{ color: col }}>{text}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{Math.round(share * 100)}%</span>
        </div>
        <div className="relative h-[clamp(0.5rem,16cqh,1rem)] overflow-hidden rounded-full bg-muted" role="meter" aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={v ?? undefined} aria-label={p.title || "ゲージ"}>
          <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${share * 100}%`, background: col }} />
        </div>
        <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums"><span>{fmtDigits(lo, g.digits)}</span><span>{fmtDigits(hi, g.digits)}</span></div>
      </div>
    );
  }
  return <Meter g={g} value={v} lo={lo} hi={hi} text={text} color={col} title={p.title} />;
}

function Meter({ g, value, lo, hi, text, color, title }: { g: GaugeSpec; value: number | null; lo: number; hi: number; text: string; color: string; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const now = useLook();
  const sharp = sharpness(now.scale);
  useEffect(() => {
    if (!box.current) return;
    const c = openChart(box.current, now.scale, (x) => setSize([x.getWidth(), x.getHeight()]));
    chart.current = c.chart;
    return () => { c.close(); chart.current = null; };
  }, [sharp]); // eslint-disable-line react-hooks/exhaustive-deps
  // 値の文字は円の内側に収まる大きさに
  const [size, setSize] = useState<[number, number]>([200, 150]);
  const font = Math.round(Math.max(12, Math.min(28, (Math.min(size[0], size[1] * 1.15) / 2) * 0.3)));
  useEffect(() => {
    const c = palette(now.tokens);
    const span = hi - lo;
    // 色の帯は外側の細い線に（値の色は帯の色）
    const bands: [number, string][] = g.bands.length
      ? [...g.bands.filter((b) => b.to < hi).map((b) => [Math.min(1, Math.max(0, (b.to - lo) / span)), b.color] as [number, string]), [1, g.bands.find((b) => b.to >= hi)?.color ?? g.bands[g.bands.length - 1].color]]
      : [[1, c.grid]];
    chart.current?.setOption({
      animation: false,
      series: [
        {
          type: "gauge", min: lo, max: hi, startAngle: 210, endAngle: -30, radius: "92%", center: ["50%", "58%"],
          progress: { show: true, width: 12, roundCap: true, itemStyle: { color } },
          axisLine: { roundCap: true, lineStyle: { width: 12, color: [[1, c.grid]] } },
          pointer: { show: false }, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: { show: false }, anchor: { show: false }, title: { show: false },
          detail: { valueAnimation: false, offsetCenter: [0, "8%"], fontSize: font, fontWeight: 600, color, fontFamily: c.font, formatter: () => text },
          data: [{ value: value ?? lo }],
        },
        ...(g.bands.length ? [{
          type: "gauge", min: lo, max: hi, startAngle: 210, endAngle: -30, radius: "100%", center: ["50%", "58%"], silent: true,
          axisLine: { lineStyle: { width: 3, color: bands } }, pointer: { show: false }, axisTick: { show: false }, splitLine: { show: false },
          axisLabel: { show: false }, detail: { show: false }, title: { show: false }, data: [],
        }] : []),
      ],
    }, true);
  }, [g, value, lo, hi, text, color, font, now.key, sharp]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="gauge relative h-full min-h-0" role="meter" aria-valuemin={lo} aria-valuemax={hi} aria-valuenow={value ?? undefined} aria-label={title || "ゲージ"}>
      <div ref={box} className="absolute inset-0" />
      <div className="pointer-events-none absolute inset-x-0 bottom-1 flex justify-between px-[12%] text-[11px] text-muted-foreground tabular-nums">
        <span>{fmtDigits(lo, g.digits)}</span><span>{fmtDigits(hi, g.digits)}</span>
      </div>
    </div>
  );
}

// ---- グラフ ----------------------------------------------------------------------------------------

/** 印ごとの色と文字: 色のルール（印の行の値で）の上に、式の見た目。 */
export function markLooks(keys: ReturnType<typeof markKeys>, looks: ({ color?: string; label?: string } | null)[] | null, ruled: ReturnType<typeof ruleLooks>): Record<string, { color?: string; label?: string }> | undefined {
  if (!looks && !ruled) return undefined;
  const out: Record<string, { color?: string; label?: string }> = {};
  keys.forEach(([k, x], i) => {
    const byRule = ruled && x.row !== null ? markColor(ruled[x.row]) : undefined;
    const l = looks?.[i];
    if (byRule || l) out[k] = { color: l?.color ?? byRule, label: l?.label };
  });
  return out;
}

export function ChartBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const spec = useMemo(() => (p.chart ? chartFromNote(p.chart, a.columns) : null) ?? autoSpec(a.columns, a.rows), [p.chart, a]);
  const view = useMemo(() => a.rows.map((_r, i) => i), [a]);
  const ruled = useMemo(() => ruleLooks(p.rules, a.columns, a.rows), [p.rules, a]);
  const keys = useMemo(() => {
    if (!p.script.trim() && !ruled) return null;
    const model = build(a.columns, a.rows, view, spec);
    return model ? markKeys(model, a.columns, a.rows, spec) : null;
  }, [a, view, spec, p.script, ruled]);
  const items = useMemo(() => (p.script.trim() ? keys?.map(([, x]) => ({ ...x, row: x.row === null ? null : rowObjects(a.columns, [a.rows[x.row]])[0] })) ?? null : null), [keys, a, p.script]);
  const { looks, error } = useLooks(p.script, items);
  const look = useMemo(() => (keys ? markLooks(keys, looks, ruled) : undefined), [keys, looks, ruled]);
  const [menu, setMenu] = useValueMenu();
  const selected = p.data ? r?.marked ?? NONE : pickedRows(p, a);
  // 項目を選んでいないグラフ（1 つの値だけ）は、意味のない棒にせず理由を
  if (p.data && p.build && !p.build.records && !p.build.group) return <Note className="noGroup m-auto text-center">項目の列が未選択（「編集…」の「項目」で選択）</Note>;
  // 絞り込んだときは全体を薄く重ねる（列が同じとき）
  const base = r?.base && r.base.columns.join("\u0001") === a.columns.join("\u0001") ? r.base.rows : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col">
        <Chart columns={a.columns} rows={a.rows} view={view} spec={spec} selected={selected} small look={look} base={base}
          onSelect={(rows, add, range) => {
            if (p.data) st.selectRows(p, rows, add, range);
            else if (rows.length) pickRow(p, a, rows[0]);
            else if (p.pick) st.setValues({ [p.pick.param]: "" });
          }}
          onContext={(rows, x, y) => setMenu({ rows, column: a.columns[spec.x] ?? "", x, y })} />
      </div>
      <ValueMenu p={p} a={a} at={menu} onClose={() => setMenu(null)} />
      {error ? <Note className="pt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}
