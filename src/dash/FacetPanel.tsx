// 分けて並べるグラフ（計算は dash/facet.ts）: 列の値ごとの小さなグラフを、パネルの大きさに合わせて並べる（入りきらなければ縦にスクロール）。
// 名前を押すとその値で、棒・点・範囲はその値と項目で、ほかのパネルを絞り込む（Ctrl・Shift で足す・外す）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Note } from "@/components/app";
import { cn } from "@/lib/utils";
import { chartFromNote } from "../notes/note";
import { Chart, autoSpec, fmtNum, markKeys, type ChartSpec } from "../ui/sql/Chart";
import type { Answer } from "../ui/sql/state";
import { type Facet, type FacetSpec, facetAt, facetLayout, facetView } from "./facet";
import { NONE, pickedRows, useLooks } from "./map-inputs";
import type { Panel } from "./model";
import { markLooks, pickRow } from "./Panels";
import { ruleLooks } from "./rules";
import { rowObjects } from "./script";
import { ValueMenu, useValueMenu } from "./ValueMenu";
import * as st from "./state";

const HEAD_H = 20;
/** 1 つの幅と高さ（見出しを除く）の、これより小さくしない大きさ。 */
const leastOf = (spec: ChartSpec, bars: number): [number, number] => (spec.kind === "pie" ? [130, 110] : bars ? [190, Math.min(320, Math.max(110, 34 + bars * 13))] : [190, 110]);

/** 分けて並べるパネルなら、その決め方と列の番号（分けないなら null）。 */
export function facetPart(p: Panel, a: Answer): { f: FacetSpec; spec: ChartSpec; at: number } | null {
  if (p.kind !== "chart" || !p.facet) return null;
  const spec = (p.chart ? chartFromNote(p.chart, a.columns) : null) ?? autoSpec(a.columns, a.rows);
  const at = facetAt(p.facet, a.columns, spec);
  return at < 0 ? null : { f: p.facet, spec, at };
}

export function FacetBody({ p, a, r, f, spec, at }: { p: Panel; a: Answer; r?: st.PanelResult; f: FacetSpec; spec: ChartSpec; at: number }) {
  // 絞り込んだときは全体を薄く重ねる（列が同じとき）
  const whole = r?.base && r.base.columns.join("\u0001") === a.columns.join("\u0001") ? r.base.rows : null;
  const view = useMemo(() => facetView(f, at, a.columns, a.rows, whole, spec, p.build), [f, at, a, whole, spec, p.build]);
  const parts = useMemo(() => view.list.map((x) => ({ model: x.model, base: x.base, axes: view.axes })), [view]);
  // 色は 1 か所の凡例で（小さなグラフには出さない）
  const small = useMemo((): ChartSpec => ({ ...spec, legend: "hide" }), [spec]);
  const legend = view.series.length && spec.legend !== "hide" && (spec.legend === "show" || view.series.length > 1) ? view.series : [];

  // 色のルールと式: 印の番号はグラフごとに数え直すので、グラフごとの鍵で
  const ruled = useMemo(() => ruleLooks(p.rules, a.columns, a.rows), [p.rules, a]);
  const keys = useMemo(() => (p.script.trim() || ruled ? view.list.map((x) => (x.model ? markKeys(x.model, a.columns, a.rows, small) : [])) : null), [p.script, ruled, view, a, small]);
  const items = useMemo(() => (p.script.trim() && keys ? keys.flat().map(([, x]) => ({ ...x, row: x.row === null ? null : rowObjects(a.columns, [a.rows[x.row]])[0] })) : null), [keys, a, p.script]);
  const { looks, error } = useLooks(p.script, items);
  const look = useMemo(() => {
    let from = 0;
    return keys?.map((list) => markLooks(list, looks?.slice(from, (from += list.length)) ?? null, ruled)) ?? null;
  }, [keys, looks, ruled]);

  const [menu, setMenu] = useValueMenu();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const bars = useMemo(() => Math.max(0, ...view.list.map((x) => (x.model?.kind === "bar" && !(spec.opts?.orient ? spec.opts.orient === "v" : x.model.ordered) ? x.model.bars.length : 0))), [view, spec]);
  const [least, leastH] = leastOf(spec, bars);
  const { cols, height } = facetLayout(view.list.length, size[0], size[1], [least, leastH + HEAD_H]);

  const selected = p.data ? r?.marked ?? NONE : pickedRows(p, a);
  const column = a.columns[at];
  // 名前で選べるのは、データの列で分けたとき
  const own = st.selections.value.find((x) => x.panel === p.id && x.dims.length === 1 && x.dims[0] === column);
  const named = Boolean(p.data && r?.dims?.includes(column));
  const count = (x: Facet): ReactNode => {
    if (x.total === null) return null;
    const unit = view.counted ? " 件" : "";
    return <span className="facetCount shrink-0 text-[11px] text-muted-foreground tabular-nums">{fmtNum(x.total)}{x.whole !== null && x.whole !== x.total ? ` / ${fmtNum(x.whole)}` : ""}{unit}</span>;
  };
  if (p.data && p.build && !p.build.group) return <Note className="noGroup m-auto text-center">項目の列が未選択（「編集…」の「項目」で選択）</Note>;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      {legend.length ? <FacetLegend series={legend} spec={spec} /> : null}
      <div ref={box} className="facets min-h-0 flex-1 overflow-x-hidden overflow-y-auto" role="group" aria-label={`${column} ごとのグラフ`}>
        {size[0] ? (
          <div className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
            {view.list.map((x, i) => {
              const on = Boolean(own && !own.not && own.tuples.some((t) => (t[0] ?? null) === x.value || (x.value === null && t[0] === "")));
              return (
                <section key={x.key} className="facet flex min-w-0 flex-col" data-facet={x.name} style={{ height }}>
                  <div className="flex shrink-0 items-baseline gap-1.5 overflow-hidden px-1 whitespace-nowrap" style={{ height: HEAD_H }}>
                    {named ? (
                      <button type="button" className={cn("facetName overflow-hidden text-xs font-semibold text-ellipsis hover:underline", on && "text-primary underline")} aria-pressed={on}
                        title={`${x.hint || x.name}（押すと、ほかのパネルをこの値で絞り込み）`}
                        onClick={(e) => st.selectTuples(p, [column], [[x.value]], e.ctrlKey || e.metaKey || e.shiftKey)}
                        onContextMenu={(e) => { if (!x.view.length) return; e.preventDefault(); setMenu({ rows: x.view, column, x: e.clientX, y: e.clientY }); }}>{x.name}</button>
                    ) : <span className="facetName overflow-hidden text-xs font-semibold text-ellipsis" title={x.hint || x.name}>{x.name}</span>}
                    {count(x)}
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col">
                    <Chart columns={a.columns} rows={a.rows} view={x.view} spec={small} selected={selected} small look={look?.[i]} part={parts[i]}
                      onSelect={(rows, add, range) => {
                        if (p.data) st.selectRows(p, rows, add, range);
                        else if (rows.length) pickRow(p, a, rows[0]);
                        else if (p.pick) st.setValues({ [p.pick.param]: "" });
                      }}
                      onContext={(rows, mx, my) => setMenu({ rows, column: a.columns[spec.x] ?? "", x: mx, y: my })} />
                  </div>
                </section>
              );
            })}
          </div>
        ) : null}
      </div>
      <ValueMenu p={p} a={a} at={menu} onClose={() => setMenu(null)} />
      {view.note ? <Note className="facetNote shrink-0">{view.note}</Note> : null}
      {error ? <Note className="text-destructive">{error}</Note> : null}
    </div>
  );
}

/** 凡例（どのグラフも同じ色）。 */
function FacetLegend({ series, spec }: { series: { name: string; other: boolean }[]; spec: ChartSpec }) {
  return (
    <div className="facetLegend flex max-h-10 shrink-0 flex-wrap gap-x-3 gap-y-0.5 overflow-auto px-1 text-xs" aria-label="凡例">
      {series.map((s, i) => (
        <span key={s.name} className="inline-flex max-w-48 items-center gap-1">
          <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: spec.colors?.[s.name] ?? (s.other ? "var(--muted-foreground)" : `var(--s${(i % 8) + 1})`) }} />
          <span className="overflow-hidden text-ellipsis whitespace-nowrap" title={s.name}>{s.name}</span>
        </span>
      ))}
    </div>
  );
}
