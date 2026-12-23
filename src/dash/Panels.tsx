// パネルの中身（数値・表・グラフ・地図・文字）。式の style はここで問う（見えているものだけ）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CarIcon, CircleCheckIcon, CircleDashedIcon, ClockIcon, EyeIcon, HouseIcon, ImageIcon, LassoIcon, ListIcon, LocateFixedIcon, MapIcon, MapPinIcon, PlaneIcon, RulerIcon, ScanIcon,
  ShipIcon, SquareDashedIcon, TrendingDownIcon, TrendingUpIcon, TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { Note } from "@/components/app";
import { cellText } from "../sql/csv";
import { Chart, autoSpec, build, markKeys, openChart, palette } from "../ui/sql/Chart";
import type { EChartsType } from "../chart/echarts";
import { sharpness, useLook } from "../core/look";
import { chartFromNote } from "../notes/note";
import type { Answer } from "../ui/sql/state";
import { recordOf } from "../map/raster";
import { PanelMap, baseProblem, type Hit, type LegendGroup, type MapInput, type MapSeat, type MapTool } from "./panel-map";
import * as dr from "./drawn";
import { BaseItems, MapLegend, MapNotes, MapPopup, MapTip, useBase } from "./MapParts";
import { SkyText } from "./SkyText";
import { NONE, pickedRows, useLooks, useMapInputs } from "./map-inputs";
import { TablePanel } from "./TablePanel";
import { rowObjects } from "./script";
import { type GaugeSpec, type Panel, MAP_OPTS, newGauge } from "./model";
import { bandColor, fill, fmtDigits, gaugeMax, numOf, numberVars, ruleFor, valueText } from "./values";
import { markColor, mergeLooks, ruleLooks } from "./rules";
import { ValueMenu, useValueMenu } from "./ValueMenu";
import { canShowOnMap } from "../core/mikage";
import * as st from "./state";
import { followExtent } from "./follow";

/** 表のパネルで式の style を問う行の上限。 */
const TABLE_STYLE_ROWS = 5000;

export function pickRow(p: Panel, a: Answer, row: number): void {
  if (!p.pick) return;
  const i = a.columns.indexOf(p.pick.column);
  if (i >= 0) st.pick(p, cellText(a.rows[row]?.[i]));
}

// ---- 数値 ------------------------------------------------------------------------------------------

/** 数値の値（1 行目のこの列、列なしは行数）。 */
function numberValue(spec: { value: string }, a: Answer): unknown {
  const vi = spec.value ? a.columns.indexOf(spec.value) : -1;
  return spec.value ? (vi >= 0 ? a.rows[0]?.[vi] ?? null : null) : a.rows.length;
}

/** 単位が空のパネルは、使っている指標の単位（「計算した指標」で決めたもの）。 */
export const metricUnit = (p: Panel) => metricOf(p)?.unit ?? "";
/** 小数の桁を決めていないパネルは、使っている指標の桁（どちらもなければ null = 自動）。 */
export const metricDigits = (p: Panel, own: number | null | undefined): number | null => own ?? metricOf(p)?.digits ?? null;
const metricOf = (p: Panel) => (p.build?.metric ? st.layout.value.metrics?.find((m) => m.name === p.build!.metric) : undefined);

const ICONS: Record<string, LucideIcon> = {
  ship: ShipIcon, plane: PlaneIcon, car: CarIcon, image: ImageIcon, eye: EyeIcon, alert: TriangleAlertIcon, check: CircleCheckIcon, clock: ClockIcon, pin: MapPinIcon,
  up: TrendingUpIcon, down: TrendingDownIcon,
};

export function NumberBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const spec = p.number ?? { value: "", reference: "", unit: "" };
  const vi = spec.value ? a.columns.indexOf(spec.value) : -1;
  const ri = spec.reference ? a.columns.indexOf(spec.reference) : -1;
  const value = spec.value ? (vi >= 0 ? a.rows[0]?.[vi] ?? null : null) : a.rows.length;
  const reference = ri >= 0 ? a.rows[0]?.[ri] ?? null : null;
  const items = useMemo(() => [{ value, reference, rows: rowObjects(a.columns, a.rows.slice(0, 1000)) }], [a, value, reference]);
  const { looks, error } = useLooks(p.script, items);
  const look = looks?.[0] ?? null;
  const factor = spec.factor ?? 1;
  const digits = metricDigits(p, spec.digits);
  const unitName = spec.unit || metricUnit(p);
  const unit = unitName ? ` ${unitName}` : "";
  const nv = numberVars(value, reference, a.rows.length, unitName, factor, digits);
  const missing = spec.value && vi < 0 ? `列「${spec.value}」なし` : "";
  // ほかの選択で絞り込んだときは、全体の値を下に
  const whole = r?.base ? numberValue(spec, r.base) : undefined;
  const wholeText = whole !== undefined ? valueText(whole, factor, digits) : "";
  const vars = { ...nv.vars, 全体: whole !== undefined ? wholeText : nv.vars.値 };
  const put = (t: string) => fill(t, vars, a.columns, a.rows[0], digits);
  // 値がない（0 行の平均・合計など）ときは、単位だけにしない
  const middle = spec.middle ? put(spec.middle) : missing || nv.vars.値 === "" ? "—" : `${nv.vars.値}${unit}`;
  const bottom = spec.bottom ? put(spec.bottom)
    : missing || (whole !== undefined ? `絞り込み中（全体 ${wholeText ? `${wholeText}${unit}` : "—"}）` : nv.diff !== null ? `${spec.reference} ${nv.vars.比べる値}（${nv.vars.差}）` : "");
  const rule = ruleFor(spec.rules, nv.value, nv.diff);
  const color = look?.color ?? (rule?.color || undefined);
  const background = look?.background ?? (rule?.background || undefined);
  // 背景に色があるとき、上・下の文字も値の色で（薄い灰色のままだと濃い背景で読めない）
  const subStyle = background && color ? { color, opacity: 0.85 } : undefined;
  const Icon = spec.icon ? ICONS[spec.icon] : null;
  const open = p.data ? () => st.showRecords(p) : undefined;
  return (
    // 文字の大きさはパネルの高さに合わせる（「画面に合わせる」で段が低くなっても収まるように）
    <div className={cn("flex h-full min-h-0 flex-col items-center justify-center overflow-hidden rounded-md px-2 text-center [container-type:size]", open && "cursor-pointer hover:bg-accent/40")}
      style={{ background }}
      onClick={open} role={open ? "button" : undefined} tabIndex={open ? 0 : undefined} title={open ? "押すと元の記録" : undefined}
      onKeyDown={open ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } } : undefined}>
      {spec.top ? <div className="numberTop max-w-full overflow-hidden text-[clamp(0.625rem,15cqh,0.8125rem)] text-ellipsis whitespace-nowrap text-muted-foreground" style={subStyle}>{put(spec.top)}</div> : null}
      <div className="flex max-w-full items-center gap-[min(0.5rem,4cqh)]">
        {Icon ? <Icon className="size-[clamp(1rem,36cqh,2rem)] shrink-0" style={{ color }} aria-hidden /> : null}
        <div className="number max-w-full overflow-hidden text-[clamp(1rem,46cqh,2.25rem)] leading-tight font-semibold tabular-nums text-ellipsis whitespace-nowrap" style={{ color }} title={cellText(value)}>
          <SkyText text={look?.text ?? middle} />
        </div>
      </div>
      <div className="numberSub mt-[min(0.25rem,3cqh)] max-w-full overflow-hidden text-[clamp(0.625rem,17cqh,0.75rem)] text-ellipsis whitespace-nowrap text-muted-foreground" style={subStyle}>
        {look?.sub ?? bottom}
      </div>
      {error ? <Note className="mt-1 text-destructive">{error}</Note> : null}
    </div>
  );
}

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

// ---- 表 --------------------------------------------------------------------------------------------

const sameColumns = (a: string[], b: string[]) => a.length === b.length && a.every((c, i) => c === b[i]);

export function TableBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const items = useMemo(() => (p.script.trim() ? rowObjects(a.columns, a.rows.slice(0, TABLE_STYLE_ROWS)) : null), [a, p.script]);
  const { looks: scripted, error } = useLooks(p.script, items);
  const ruled = useMemo(() => ruleLooks(p.rules, a.columns, a.rows), [p.rules, a]);
  const looks = useMemo(() => mergeLooks(ruled, scripted), [ruled, scripted]);
  const marked = p.data ? r?.marked ?? NONE : pickedRows(p, a);
  const clickable = Boolean(p.data ? r?.dims?.length : p.pick);
  const [menu, setMenu] = useValueMenu();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TablePanel columns={a.columns} rows={a.rows} widthRows={r?.base && sameColumns(r.base.columns, a.columns) ? r.base.rows : undefined} marked={marked} clickable={clickable} looks={looks}
        onPick={(row, add) => (p.data ? st.selectRows(p, [row], add) : pickRow(p, a, row))}
        onContext={(row, column, x, y) => setMenu({ rows: [row], column, x, y })} />
      <ValueMenu p={p} a={a} at={menu} onClose={() => setMenu(null)} />
      {/* データのパネルは行の数をいつも出す（絞り込んだときに表の高さが変わらないように） */}
      {p.data || r?.base ? <Note className="tableCount h-5 shrink-0 overflow-hidden pt-1 leading-4 whitespace-nowrap">{a.rows.length.toLocaleString("ja-JP")} 行{r?.base ? `（全体 ${r.base.rows.length.toLocaleString("ja-JP")} 行から絞り込み）` : ""}</Note> : null}
      {error ? <Note className="pt-1 text-destructive">{error}</Note> : null}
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

// ---- 地図 ------------------------------------------------------------------------------------------

/** 作り直す地図の見ている所（明暗が変わるとパネルをすべて作り直す。同じダッシュボードで、外した直後に作り直した地図だけが受け取る）。 */
const seats = new Map<string, { seat: MapSeat; board: number }>();

export function MapBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const box = useRef<HTMLDivElement>(null);
  const ctl = useRef<PanelMap | null>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [tool, setTool] = useState<MapTool>("");
  const opts = p.mapOpts ?? MAP_OPTS;
  const [popup, setPopup] = useState<{ hit: Hit; x: number; y: number } | null>(null);
  const [legend, setLegend] = useState<LegendGroup[]>([]);
  const [showLegend, setShowLegend] = useState(opts.legend);
  useEffect(() => setShowLegend(opts.legend), [opts.legend]);
  const [measure, setMeasure] = useState("");
  const [baseNow, setBase] = useBase(p);
  // 見えている範囲でほかのパネルを絞る地図か（データのあるダッシュボードなら、自分の問いだけの地図でも）
  const byExtent = st.aoi.value?.panel === p.id;
  const canExtent = st.layout.value.data.length > 0;
  const m = useMapInputs(p, a, r);
  const { inputs, specs, groupPanels, marks, marksKey, anyMarked, selectable, picked, multi, rowsAll, fitKey, dataKey, othersKey } = m;
  const groupOf = (key: string) => groupPanels.find((g) => g.id === key);
  /** 押した: その組の記録を選ぶ（Ctrl なしはほかの組の選択を外す）。何もないところは、この地図の選択を外す。 */
  const pickRef = useRef((_hit: Hit | null, _add: boolean, _pixel: number[]) => {});
  pickRef.current = (hit, add, pixel) => {
    setPopup(hit && opts.popup ? { hit, x: pixel[0], y: pixel[1] } : null);
    const g = hit ? groupOf(hit.key) : undefined;
    if (!add) for (const o of groupPanels) if (o.data && o !== g && st.selections.peek().some((x) => x.panel === o.id)) st.clearSelection(o.id);
    if (!hit) return;
    if (g?.data) st.selectRows(g, [hit.row], add);
    else if (g === p) pickRow(p, a, hit.row);
  };
  const areaRef = useRef((_rows: Map<string, number[]>, _add: boolean) => {});
  areaRef.current = (rows, add) => {
    for (const g of groupPanels) {
      const got = rows.get(g.id);
      if (g.data && got && st.results.peek()[g.id]?.dims?.length) st.selectRows(g, got, add);
    }
  };
  const resumed = useRef(false);
  useEffect(() => {
    if (!box.current) return;
    ctl.current = new PanelMap(box.current, (hit, add, pixel) => pickRef.current(hit, add, pixel), (text, x, y) => setTip(text ? { text, x, y } : null),
      (rows, add) => areaRef.current(rows, add), () => setPopup(null));
    ctl.current.onExtent = (box) => st.moveAoi(p.id, box);
    ctl.current.onMeasure = setMeasure;
    ctl.current.onDrawn = dr.finishDraw;
    ctl.current.onEdited = dr.editShape;
    ctl.current.onPart = (i) => { dr.removePart(i); };
    const board = st.openedAt();
    const had = seats.get(p.id);
    resumed.current = had?.board === board;
    if (had && resumed.current) ctl.current.resume(had.seat);
    return () => {
      const seat = ctl.current?.seat();
      if (seat) {
        const left = { seat, board };
        seats.set(p.id, left);
        window.setTimeout(() => { if (seats.get(p.id) === left) seats.delete(p.id); });
      }
      ctl.current?.dispose();
      ctl.current = null;
    };
  }, []);
  // 入力の部品の「地図で置く・描く」: どの地図でも描ける。描いた形・部品の今の形を重ねる
  const drawAsk = dr.drawAsk.value;
  const drawnShapes = dr.drawnShapes.value;
  const shownShapes = dr.shownShapes.value;
  useEffect(() => { ctl.current?.setDraw(drawAsk); if (drawAsk) setPopup(null); }, [drawAsk]);
  useEffect(() => {
    const owners = new Set([...Object.keys(shownShapes), ...Object.keys(drawnShapes)]);
    ctl.current?.setSketch([...owners].flatMap((o): { owner: string; shape: dr.Shape; drawn: boolean }[] =>
      (drawnShapes[o] ? [{ owner: o, shape: drawnShapes[o], drawn: true }] : shownShapes[o] ? [{ owner: o, shape: shownShapes[o], drawn: false }] : [])));
  }, [drawnShapes, shownShapes]);
  const focus = dr.focusShapes.value;
  useEffect(() => { if (focus) ctl.current?.showSketch(); }, [focus]);
  // 表示の部品「MIKAGE と連動」: QGIS の地図の範囲へ
  const fromMikage = followExtent.value;
  useEffect(() => {
    // 作り直した地図は、前に合わせた範囲でなく、今見ていた所のまま
    if (fromMikage && !resumed.current) ctl.current?.fitLonLat(fromMikage.box);
    resumed.current = false;
  }, [fromMikage]);
  const drawn = useRef<MapInput[]>([]);
  useEffect(() => {
    if (!ctl.current) return;
    // 位置の列がない結果では、前の答えの印を残さない（地図は背景だけに）
    if (inputs.length === drawn.current.length && inputs.every((x, i) => x === drawn.current[i])) return;
    drawn.current = inputs;
    setLegend(ctl.current.set(inputs, fitKey, dataKey));
    for (const [k, v] of marks) ctl.current.select(k, v);
  });
  // 問いが変わったら、開いていた記録の窓を閉じる
  useEffect(() => setPopup(null), [fitKey]);
  useEffect(() => { ctl.current?.setBase(baseNow); }, [baseNow]);
  useEffect(() => { ctl.current?.setScale(Boolean(opts.scale)); }, [opts.scale]);
  const followed = useRef(othersKey);
  useEffect(() => {
    if (!opts.follow || !groupPanels.some((g) => g.data) || followed.current === othersKey) return;
    followed.current = othersKey;
    if (!(othersKey && anyMarked && ctl.current?.zoomTo(marks))) ctl.current?.home();
  }, [othersKey, a, marksKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { for (const [k, v] of marks) ctl.current?.select(k, v); /* 描き直さずに印だけ */ }, [marksKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { ctl.current?.setTool(tool); }, [tool]);
  useEffect(() => {
    const off = () => setTool("");
    window.addEventListener("dash:clear-tools", off);
    return () => window.removeEventListener("dash:clear-tools", off);
  }, []);
  // 描いて寄せた後（上の set より後）に、見えている範囲を知らせ始める
  useEffect(() => { ctl.current?.setExtentFilter(byExtent); }, [byExtent]);
  // 印のない組（0 件など）しかなければ、空の凡例の枠を出さない
  const keyed = legend.filter((g) => g.heat || g.items.length);
  const pop = popup ? inputs.find((x) => x.key === popup.hit.key) : undefined;
  const popRow = pop ? recordOf(pop, popup!.hit.row) : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md border">
        <div ref={box} className="panelMap absolute inset-0" />
        <div className="mapTools absolute top-1.5 right-1.5 z-10 flex gap-0.5 rounded-md border bg-card/90 p-0.5 shadow-xs">
          {selectable ? (
            <>
              <Button variant={tool === "box" ? "secondary" : "ghost"} size="icon-xs" aria-pressed={tool === "box"} title="四角で囲んで選ぶ（Ctrl で足す）" aria-label="四角で選ぶ"
                onClick={() => setTool(tool === "box" ? "" : "box")}><SquareDashedIcon /></Button>
              <Button variant={tool === "circle" ? "secondary" : "ghost"} size="icon-xs" aria-pressed={tool === "circle"} title="円で囲んで選ぶ（中心から引っ張る。Ctrl で足す）" aria-label="円で選ぶ"
                onClick={() => setTool(tool === "circle" ? "" : "circle")}><CircleDashedIcon /></Button>
              <Button variant={tool === "lasso" ? "secondary" : "ghost"} size="icon-xs" aria-pressed={tool === "lasso"} title="投げ縄で囲んで選ぶ（Ctrl で足す）" aria-label="投げ縄で選ぶ"
                onClick={() => setTool(tool === "lasso" ? "" : "lasso")}><LassoIcon /></Button>
            </>
          ) : null}
          {canExtent ? (
            <Button variant={byExtent ? "secondary" : "ghost"} size="icon-xs" aria-pressed={byExtent} title={byExtent ? "表示範囲の絞り込みを解除" : "表示範囲で絞り込む（ほかのパネルを、見えている範囲の記録だけに。地図を動かすと変わる）"} aria-label="表示範囲で絞り込む"
              onClick={() => st.setAoi(byExtent ? null : p.id)}><ScanIcon /></Button>
          ) : null}
          {anyMarked ? (
            <Button variant="ghost" size="icon-xs" title="選んだ記録へ寄せる" aria-label="選んだ記録へ寄せる" onClick={() => ctl.current?.zoomTo(marks)}><LocateFixedIcon /></Button>
          ) : null}
          <Button variant="ghost" size="icon-xs" title="全体に戻す（すべての記録が入る範囲）" aria-label="全体に戻す" disabled={!rowsAll} onClick={() => ctl.current?.home()}><HouseIcon /></Button>
          {canShowOnMap() && a.rows.length ? (
            <Button variant="ghost" size="icon-xs" title={picked.size ? "選んだ記録を MIKAGE（QGIS）の地図で見る" : "記録を MIKAGE（QGIS）の地図で見る"} aria-label="MIKAGE の地図で見る"
              onClick={() => void st.showOnMap(p, p.data ? undefined : picked.size ? [...picked] : undefined)}><MapIcon /></Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant={tool === "length" || tool === "area" ? "secondary" : "ghost"} size="icon-xs" title="測る・背景地図" aria-label="測る・背景地図"><RulerIcon /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs text-muted-foreground">測る（ダブルクリックで終わり）</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={tool === "length" || tool === "area" ? tool : ""} onValueChange={(v) => setTool(v === tool ? "" : (v as MapTool))}>
                <DropdownMenuRadioItem value="length">距離</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="area">面積</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="">測らない</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <BaseItems value={baseNow} onChange={setBase} />
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant={showLegend ? "secondary" : "ghost"} size="icon-xs" aria-pressed={showLegend} title="凡例" aria-label="凡例" disabled={!keyed.length}
            onClick={() => setShowLegend(!showLegend)}><ListIcon /></Button>
        </div>
        {drawAsk ? (
          <div className="mapDrawAsk absolute bottom-1.5 left-1/2 z-10 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-1.5 rounded border border-orange-400 bg-card/95 px-2 py-0.5 text-xs shadow-xs">
            <span className="overflow-hidden text-ellipsis whitespace-nowrap"><b>{drawAsk.label}</b>: {dr.askText(drawAsk)}（Esc {drawAsk.how === "vertices" || drawAsk.how === "remove" ? "で終わる" : "でやめる"}）</span>
            <Button variant="ghost" size="xs" className="h-5 px-1.5" onClick={() => dr.stopDraw()}>{drawAsk.how === "vertices" || drawAsk.how === "remove" ? "終わる" : "やめる"}</Button>
          </div>
        ) : null}
        {measure ? <div className="mapMeasure pointer-events-none absolute bottom-1.5 left-1/2 z-10 -translate-x-1/2 rounded border bg-card/90 px-2 py-0.5 text-xs font-medium shadow-xs">{measure}</div> : null}
        {showLegend && keyed.length ? <MapLegend groups={keyed} /> : null}
        {pop && popRow ? <MapPopup columns={popRow.columns} row={popRow.row} at={popup!} box={box.current} title={multi ? pop.title ?? p.title : p.title} onClose={() => setPopup(null)} /> : null}
        <MapTip tip={tip} />
        {typeof specs === "string" && !inputs.length ? <div className="absolute inset-0 flex items-center justify-center p-3"><Note className="rounded bg-card/90 px-2 py-1">{specs}</Note></div>
          : !rowsAll && p.text.trim() ? <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center"><Note className="noRows rounded bg-card/90 px-2 py-0.5">該当する記録なし（0 件）</Note></div> : null}
      </div>
      <MapNotes p={p} m={m} base={baseProblem.value} />
    </div>
  );
}

// ---- 文字 ------------------------------------------------------------------------------------------

/** 文字のパネル（# 見出し・- 箇条書き・空行で段落。HTML にはしない）。問いがあれば {列名}・{行数} に 1 行目の値を差し込む。 */
export function TextBody({ p, a }: { p: Panel; a?: Answer }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={blocks.length} className="ml-5 list-disc">{list.map((t, i) => <li key={i}><SkyText text={t} /></li>)}</ul>);
    if (para.length) blocks.push(<p key={blocks.length} className="whitespace-pre-wrap"><SkyText text={para.join("\n")} /></p>);
    list = [];
    para = [];
  };
  const body = a ? fill(p.body, { 行数: a.rows.length.toLocaleString("ja-JP") }, a.columns, a.rows[0]) : p.body;
  for (const line of body.split(/\r?\n/)) {
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const li = /^\s*[-・]\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push(h[1].length === 1 ? <h3 key={blocks.length} className="text-base font-semibold"><SkyText text={h[2]} /></h3> : <h4 key={blocks.length} className="text-sm font-semibold"><SkyText text={h[2]} /></h4>);
    } else if (li) {
      if (para.length) flush();
      list.push(li[1]);
    } else if (!line.trim()) flush();
    else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  return <div className="textPanel flex h-full flex-col gap-1.5 overflow-auto text-sm">{blocks.length ? blocks : <Note>（文字なし）</Note>}</div>;
}

export type { SqlValue };
