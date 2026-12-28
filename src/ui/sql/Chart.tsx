// 結果のグラフ（Apache ECharts で描く）。棒・折れ線・面・散布図・ヒストグラム・円・カレンダーヒート。表と選んだ行を共有する（グラフで選ぶと表でも選ばれる）。
// 押す・Ctrl（Shift）で足す・外す、折れ線・面は横に、散布図は四角にドラッグして範囲で選ぶ。何もないところを押すと解除。
// base（全体の行）を渡すと、全体を薄く後ろに重ね、rows を濃く出す（ダッシュボードの絞り込み）。
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { osDark } from "../../core/dark";
import { hooks } from "../../core/hooks";
import { usePointerDrag } from "../pointer-drag";
import { localPoint, scaleOf, sharpness, useLook } from "../../core/look";
import { cssColor } from "../../map/colors";
import { echarts, type EChartsType } from "../../chart/echarts";
import { CHART } from "./parts";
import { type ChartSpec, type Model, build, rowsInRange } from "./chart-model";
import { type Built, type ChartAxes, type Looks, type OptionInput, type Palette, chartOption } from "./chart-option";
import type { MarkExtra } from "./chart-more-option";

export * from "./chart-model";

/** 小さな枠（ダッシュボードのパネル。パネルの枠があるので線なし）。 */
const SMALL_BOX = "min-h-12 rounded-none border-0 bg-transparent p-0";
const FONT = "system-ui, 'Segoe UI', 'Meiryo UI', 'Yu Gothic UI', sans-serif";
/** ドラッグを範囲の選択とみなす動きの大きさ（px）。 */
const DRAG_PX = 5;

/** グラフの色（tokens はダッシュボードのパネルの色。なければ画面の CSS の変数を解く。暗い画面にも合う）。 */
export function palette(tokens: Record<string, string> | null = null): Palette {
  const c = (name: string) => tokens?.[name] || cssColor(name);
  return {
    series: Array.from({ length: 8 }, (_v, i) => c(`--s${i + 1}`)),
    other: c("--muted-foreground"), ink: c("--foreground"), muted: c("--muted-foreground"),
    grid: c("--border"), surface: c("--surface") || "#ffffff", font: FONT, bad: c("--destructive") || "#d92d20",
  };
}

/** グラフを枠に描く（枠の大きさに合わせ続ける）。拡大している所では、文字がぼけない細かさで描く。 */
export function openChart(el: HTMLElement, scale: number, onSize?: (c: EChartsType) => void): { chart: EChartsType; close: () => void } {
  const chart = echarts.init(el, undefined, { renderer: "canvas", ...(scale > 1.05 ? { devicePixelRatio: (window.devicePixelRatio || 1) * sharpness(scale) } : {}) });
  const ro = new ResizeObserver(() => { chart.resize(); onSize?.(chart); });
  ro.observe(el);
  return { chart, close: () => { ro.disconnect(); chart.dispose(); } };
}

interface Props {
  columns: string[];
  rows: SqlValue[][];
  /** 表に出している行（元の番号、表の順）。 */
  view: number[];
  spec: ChartSpec;
  selected: Set<number>;
  /** range: 折れ線・散布図のドラッグの範囲で選んだ。 */
  onSelect: (rows: number[], add: boolean, range?: boolean) => void;
  /** 印ごとの色と添える文字（ダッシュボードの式。鍵は markKeys と同じ）。 */
  look?: Looks;
  /** 小さな枠に収める（ダッシュボードのパネル）。 */
  small?: boolean;
  /** 全体の行（同じ列。絞り込む前）。あれば全体を薄く重ねる。 */
  base?: SqlValue[][] | null;
  /** 作ってある中身（分けて並べるグラフの 1 つ。あれば rows・view・base から作らず、軸は axes・小さな枠の描き方で）。 */
  part?: { model: Model | null; base: Model | null; axes: ChartAxes };
  /** 印を右クリック（その印の行と、画面の座標）。なしはブラウザのメニュー。 */
  onContext?: (rows: number[], x: number, y: number) => void;
}

interface Brush { x0: number; y0: number; x1: number; y1: number; on: boolean }

export function Chart({ columns, rows, view, spec, selected, onSelect, look, small, base, part, onContext }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const inst = useRef<EChartsType | null>(null);
  const built = useRef<Built | null>(null);
  const select = useRef(onSelect);
  select.current = onSelect;
  const context = useRef(onContext);
  context.current = onContext;
  const brushRef = useRef<Brush | null>(null);
  /** ドラッグのあとの click は選択にしない。 */
  const dragged = useRef(false);
  const [brush, setBrush] = useState<Brush | null>(null);
  // 凡例で隠した系列（グラフの決め方が変わったら戻す）
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const lastLegend = useRef<{ name: string; at: number; before: Set<string> } | null>(null);
  const specKey = `${spec.kind}|${spec.x}|${spec.ys.join(",")}|${spec.color}|${spec.opts?.orient ?? ""}`;
  useEffect(() => setHidden(new Set()), [specKey]);
  const baseModel = useMemo(() => (part ? part.base : base ? build(columns, base, base.map((_r, i) => i), spec) : null), [columns, base, spec, part]);
  const model = useMemo(() => (part ? part.model : build(columns, rows, view, spec, baseModel)), [columns, rows, view, spec, baseModel, part]);
  const modelRef = useRef<Model | null>(model);
  modelRef.current = model;
  // 明暗・パネルの色が変わったら、文字と線の色を読み直す
  const dark = osDark.value;
  const now = useLook();
  const sharp = sharpness(now.scale);
  const out = useMemo(() => (model ? chartOption({ model, base: baseModel, columns, rows, spec, selected, look, palette: palette(now.tokens), small, hidden, ...(part ? { mini: true, axes: part.axes } : {}) }) : null), [model, baseModel, columns, rows, spec, selected, look, small, hidden, dark, now.key, part]);
  built.current = out;

  const lastShape = useRef("");
  useEffect(() => {
    const el = host.current!;
    const { chart, close } = openChart(el, now.scale);
    inst.current = chart;
    lastShape.current = "";
    chart.on("click", (p) => {
      if (dragged.current) return;
      const e = (p.event as { event?: MouseEvent } | undefined)?.event;
      const rs = built.current?.rowsAt(p.seriesId ?? "", p.dataIndex, p as MarkExtra) ?? [];
      if (rs.length) select.current(rs, Boolean(e && (e.shiftKey || e.ctrlKey || e.metaKey)));
    });
    // 印を右クリック: 呼ぶ側のメニュー（印のないところはブラウザのメニュー）
    chart.on("contextmenu", (p) => {
      const e = (p.event as { event?: MouseEvent } | undefined)?.event;
      const rs = built.current?.rowsAt(p.seriesId ?? "", p.dataIndex, p as MarkExtra) ?? [];
      if (!e || !rs.length || !context.current) return;
      e.preventDefault();
      context.current(rs, e.clientX, e.clientY);
    });
    // 凡例: 押すとその系列の表示・非表示、ダブルクリックでその系列だけ（もう一度で全部）
    chart.on("legendselectchanged", (raw) => {
      const p = raw as { name: string; selected: Record<string, boolean> };
      const now = Date.now();
      const last = lastLegend.current;
      const names = Object.keys(p.selected);
      if (last && last.name === p.name && now - last.at < 400) {
        lastLegend.current = null;
        const only = names.every((n) => (n === p.name ? !last.before.has(n) : last.before.has(n)));
        setHidden(only ? new Set() : new Set(names.filter((n) => n !== p.name)));
        return;
      }
      lastLegend.current = { name: p.name, at: now, before: hiddenRef.current };
      setHidden(new Set(names.filter((n) => !p.selected[n])));
    });
    chart.getZr().on("click", (e) => {
      if (dragged.current || e.target) return;
      select.current([], false);
    });
    return () => {
      close();
      inst.current = null;
    };
  }, [sharp]); // eslint-disable-line react-hooks/exhaustive-deps

  const o = spec.opts;
  const shape = model ? `${model.kind}|${baseModel ? 1 : 0}|${model.kind === "line" || model.kind === "area" ? (model.names ? "n" : Number(model.time)) : ""}|${o?.orient ?? ""}|${model.kind === "bar" && model.ordered ? 1 : ""}|${o?.stack ?? ""}|${(o?.right ?? []).join(",")}|${o?.legendAt ?? ""}` : "";
  useEffect(() => {
    const chart = inst.current;
    if (!chart) return;
    if (!out) {
      chart.clear();
      lastShape.current = "";
      return;
    }
    chart.setOption(out.option, shape !== lastShape.current ? { notMerge: true } : { replaceMerge: ["series", "xAxis", "yAxis"] });
    lastShape.current = shape;
  }, [out, shape, sharp]);

  // 範囲で選ぶ（折れ線・面・散布図）
  const ranged = model?.kind === "line" || model?.kind === "area" || model?.kind === "scatter";
  const local = (e: { clientX: number; clientY: number }) => localPoint(host.current!, e);
  const down = (e: ReactPointerEvent) => {
    dragged.current = false;
    if (!ranged || e.button !== 0 || !inst.current) return;
    const [x, y] = local(e);
    if (!inst.current.containPixel({ gridIndex: 0 }, [x, y])) return;
    brushRef.current = { x0: x, y0: y, x1: x, y1: y, on: false };
    follow(e);
  };
  const move = (e: PointerEvent) => {
    const b = brushRef.current;
    if (!b) return;
    const [x, y] = local(e);
    const next = { ...b, x1: x, y1: y, on: b.on || Math.abs(x - b.x0) > DRAG_PX || Math.abs(y - b.y0) > DRAG_PX };
    brushRef.current = next;
    if (next.on) {
      if (!b.on) host.current?.parentElement?.setPointerCapture(e.pointerId);
      setBrush(next);
    }
  };
  const up = (e: PointerEvent) => {
    const b = brushRef.current;
    brushRef.current = null;
    setBrush(null);
    if (!b?.on || !inst.current || !modelRef.current) return;
    dragged.current = true;
    const [ax, ay] = inst.current.convertFromPixel({ gridIndex: 0 }, [b.x0, b.y0]) as number[];
    const [bx, by] = inst.current.convertFromPixel({ gridIndex: 0 }, [b.x1, b.y1]) as number[];
    select.current(rowsInRange(modelRef.current, ax, bx, ay, by), e.shiftKey || e.ctrlKey || e.metaKey, true);
  };
  const follow = usePointerDrag({ move, up, cancel: () => { brushRef.current = null; setBrush(null); } });
  const grid = brush && inst.current ? gridRect(inst.current) : null;
  return (
    <div className={cn(CHART.box, small && SMALL_BOX)} onPointerDown={down}>
      <div ref={host} className={cn("echart absolute inset-1", model?.note && !part && "bottom-6")} role="img" aria-label={`${columns[spec.x] ?? ""} のグラフ`} data-kind={model?.kind ?? ""} />
      {brush && grid ? (
        <div className="brush pointer-events-none absolute border border-dashed border-primary bg-accent/50"
          style={model?.kind === "line" || model?.kind === "area"
            ? { left: 4 + Math.min(brush.x0, brush.x1), top: 4 + grid.y, width: Math.abs(brush.x1 - brush.x0), height: grid.height }
            : { left: 4 + Math.min(brush.x0, brush.x1), top: 4 + Math.min(brush.y0, brush.y1), width: Math.abs(brush.x1 - brush.x0), height: Math.abs(brush.y1 - brush.y0) }} />
      ) : null}
      {!model ? <div className="absolute inset-0 flex items-center justify-center"><Note className="p-2">この結果ではグラフの描画不可（数値の列か行なし）</Note></div> : null}
      {model?.note && !part ? <Note className={cn(CHART.note, "absolute right-2 bottom-1 bg-surface/80")}>{model.note}</Note> : null}
    </div>
  );
}

/** 描く所（格子）の位置（px）。 */
function gridRect(chart: EChartsType): { x: number; y: number; width: number; height: number } | null {
  // ECharts の公開の API に格子の四角がないため、座標系から読む
  const grid = (chart as unknown as { getModel(): { getComponent(t: string, i: number): { coordinateSystem?: { getRect(): { x: number; y: number; width: number; height: number } } } | undefined } })
    .getModel().getComponent("grid", 0);
  return grid?.coordinateSystem?.getRect() ?? null;
}

/** 印の真ん中（画面の座標。試験で押す・チュートリアルの実演の指し先）。el はグラフの枠かその中。描いている途中（動き）は null
 * （伸びている途中の棒は真ん中を押しても当たらない）。 */
export function markAt(el: Element, seriesId = "v0", index = 0): { x: number; y: number } | null {
  const node = el.matches(".echart") ? el : el.querySelector(".echart");
  const chart = node ? echarts.getInstanceByDom(node as HTMLElement) : undefined;
  if (!chart || !node) return null;
  if ((chart.getZr() as unknown as { animation?: { isFinished?(): boolean } }).animation?.isFinished?.() === false) return null;
  type Data = { getItemLayout(i: number): unknown; getLayout(key: string): unknown; count(): number };
  const s = (chart as unknown as { getModel(): { getSeries(): { id: string; getData(): Data }[] } }).getModel().getSeries().find((x) => x.id === seriesId);
  if (!s || index >= s.getData().count()) return null;
  const r = node.getBoundingClientRect();
  const k = scaleOf(node);
  const at = s.getData().getItemLayout(index) as number[] | { x: number; y: number; width?: number; height?: number; dx?: number; dy?: number } | null;
  if (!at) {
    // 折れ線・面の点の位置は、系列にまとめて [x, y, x, y, …]
    const line = s.getData().getLayout("points") as ArrayLike<number> | undefined;
    if (line) return { x: r.left + line[index * 2] * k, y: r.top + line[index * 2 + 1] * k };
    // 自分で描く系列（タイムラインの帯・点）: 値 [行, 始まり, 終わり] の真ん中
    const item = ((chart.getOption() as { series?: { id?: string; data?: { value?: number[] }[] }[] }).series ?? []).find((x) => x.id === seriesId)?.data?.[index]?.value;
    if (!item || item.length < 3) return null;
    const px = chart.convertToPixel({ seriesId }, [(item[1] + item[2]) / 2, item[0]]) as number[] | undefined;
    return px ? { x: r.left + px[0] * k, y: r.top + px[1] * k } : null;
  }
  if (!Array.isArray(at) && at.dx !== undefined) {
    // サンキーの節は x・y・dx・dy（系列の枠の中の位置）
    const box = (s as unknown as { layoutInfo?: { x: number; y: number } }).layoutInfo ?? { x: 0, y: 0 };
    return { x: r.left + (box.x + at.x + at.dx / 2) * k, y: r.top + (box.y + at.y + (at.dy ?? 0) / 2) * k };
  }
  const [x, y] = Array.isArray(at) ? at : [at.x + (at.width ?? 0) / 2, at.y + (at.height ?? 0) / 2];
  return { x: r.left + x * k, y: r.top + y * k };
}

/** 描いた系列の種類（テストが読む）。 */
export function typesAt(el: Element): string[] {
  const node = el.matches(".echart") ? el : el.querySelector(".echart");
  const chart = node ? echarts.getInstanceByDom(node as HTMLElement) : undefined;
  return chart ? ((chart.getOption() as { series?: { type?: string }[] }).series ?? []).map((s) => s.type ?? "") : [];
}

hooks.chart = { markAt, typesAt };

/** グラフを画面に出さずに描いた Canvas（PNG・PowerPoint の保存。凡例なし、動きなし、2 倍の細かさ）。 */
export function chartCanvas(input: Omit<OptionInput, "palette" | "legend" | "animation">, w: number, h: number, scale = 2): HTMLCanvasElement {
  const div = document.createElement("div");
  div.style.cssText = `position:fixed;left:-10000px;top:0;width:${w}px;height:${h}px`;
  document.body.append(div);
  const chart = echarts.init(div, undefined, { renderer: "canvas", width: w, height: h, devicePixelRatio: scale });
  try {
    chart.setOption(chartOption({ ...input, palette: palette(), legend: false, animation: false }).option);
    const src = div.querySelector("canvas")!;
    const copy = document.createElement("canvas");
    copy.width = src.width;
    copy.height = src.height;
    copy.getContext("2d")!.drawImage(src, 0, 0);
    return copy;
  } finally {
    chart.dispose();
    div.remove();
  }
}
