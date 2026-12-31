// 表示の部品「空間・時空間の分析」: 地図の画面の「分析」の 7 つ（クロス K・共起（場所・まとまり）・ノックス・マンテル・
// 時空間ホットスポット・エマージング）を、パネルのデータの行で計算して見せる。ほかのパネルの選択・期間で絞った行で計算し直し、
// 格子・組・ますを押すと、その点の行を選んでほかのパネルを絞る（Ctrl・Shift で足す。もう一度押すと外す）。
// 中身の計算は spatial-core.ts（DOM なし）と分析のワーカー（パネルごと: stats-runner.ts）。
import { useEffect, useMemo, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Bar, Note, Notice } from "@/components/app";
import * as ms from "../../ui/map/state";
import { areaShapes, loadAreas } from "../areas";
import { columnRoles, placeColumns } from "../../map/spec";
import { HOTSPOT, cssColor } from "../../map/colors";
import { heatCss } from "../../map/heat";
import { useCalmKey, useLook } from "../../core/look";
import { patternName } from "../../stats/hotspot";
import { AN_HINT, AN_LABEL, AN_ORDER } from "../../stats/params";
import { fmtNum } from "../../ui/sql/chart-model";
import { KNOX_TONE, LiftGraph, LineChart, Scatter, Summary, TABLE, TABLE_BOX, Table } from "../../ui/map/Analysis";
import { knoxTone } from "../../ui/map/analysis-figures";
import { PanelMap, type Hit, type LegendGroup, type MapInput } from "../panel-map";
import * as st from "../state";
import type { Panel } from "../model";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import {
  DAY_PREFIX, type SpatialOpts, type SpatialResult, type SpatialValue, cellLayer, cellRows, cellsOfRows, guessGroup, guessType, knoxRows, needsPlace, needsTime,
  needsType, optsKey, patternRows, placeOf, prepare, rowsKey, setRows, spatialOpts, stepText, timeColumn, valuesOf,
} from "./spatial-core";
import { Cancelled, StatsRunner } from "./stats-runner";
import { Choose, Num, Row, Words, columnOptions, useChoose, waitData } from "./common";

type Answer = NonNullable<st.PanelResult["answer"]>;

const fmt = (n: number) => n.toLocaleString("ja-JP");
const fixed = (v: number, d = 3) => (Number.isFinite(v) ? v.toLocaleString("ja-JP", { maximumFractionDigits: d, minimumFractionDigits: 0 }) : "—");
const pText = (p: number | null) => (p === null ? "—" : p < 0.001 ? "< 0.001" : fixed(p, 3));
const meters = (m: number) => (m >= 1000 ? `${fixed(m / 1000, 2)} km` : `${fixed(m, 0)} m`);
const NONE = new Set<number>();
/** 入れ替えが 0 回のときの言葉（有意かどうかは言えない）。 */
const NO_SIM = "入れ替え 0 回のため、偶然との違いは判定なし";

let seq = 0;

/** 答えにつけた番号（地図を寄せ直す目印）。 */
type Done = SpatialResult & { id: number };

export function SpatialBody(props: ViewProps) {
  const wait = waitData(props.p, props.r, "分析");
  if (wait) return <div className="flex h-full">{wait}</div>;
  return <SpatialRun {...props} a={props.r!.answer!} />;
}

function SpatialRun({ p, r, opts: raw, a }: ViewProps & { a: Answer }) {
  const o = useMemo(() => spatialOpts(raw), [raw]);
  const columns = a.columns;
  const rows = a.rows as unknown[][];
  const place = useMemo(() => placeOf(columns, rows), [a]); // eslint-disable-line react-hooks/exhaustive-deps
  const tcol = timeColumn(columns, rows, o.time, st.timeColumnOf(p.data));
  const guessed = useMemo(() => guessType(columns, rows), [a]); // eslint-disable-line react-hooks/exhaustive-deps
  const eff: SpatialOpts = { ...o, typeCol: o.typeCol && columns.includes(o.typeCol) ? o.typeCol : needsType(o.kind) ? guessed : o.typeCol, groupCol: o.groupCol || guessGroup(columns, tcol) };
  const placeOk = typeof place !== "string";
  const areasNeeded = placeOk && needsPlace(o.kind) && place.kind === "area";
  const areas = areaShapes.value;
  useEffect(() => { if (areasNeeded && !areas) void loadAreas(); }, [areasNeeded, areas]);
  const used = [...(placeOk && needsPlace(o.kind) ? placeColumns(place) : []), tcol, eff.typeCol, eff.groupCol.startsWith(DAY_PREFIX) ? eff.groupCol.slice(DAY_PREFIX.length) : eff.groupCol, eff.weight].filter(Boolean);
  const usedKey = used.join("\u0001");
  const rk = useMemo(() => rowsKey(columns, rows, used), [a, usedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = `${optsKey(eff)}|${tcol}|${rk}|${areasNeeded && areas ? "areas" : ""}`;

  const runner = useRef<StatsRunner | null>(null);
  useEffect(() => () => runner.current?.dispose(), []);
  const [res, setRes] = useState<Done | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState(0);
  const gen = useRef(0);
  const now = useRef({ a, place, tcol, eff, areas });
  now.current = { a, place, tcol, eff, areas };
  const start = () => {
    const mine = ++gen.current;
    const { a: ans, place: pl, tcol: tc, eff: e, areas: ar } = now.current;
    if (needsPlace(e.kind) && typeof pl === "string") {
      runner.current?.stop();
      setBusy(false);
      setErr(pl);
      setRes(null);
      return;
    }
    let prep: ReturnType<typeof prepare>;
    try {
      prep = prepare(e, ans.columns, ans.rows as unknown[][], typeof pl === "string" ? null : pl, tc, ar ?? undefined);
    } catch (x) {
      runner.current?.stop();
      setBusy(false);
      setErr((x as Error).message);
      setRes(null);
      return;
    }
    runner.current ??= new StatsRunner();
    setBusy(true);
    setProg(0);
    const t0 = performance.now();
    runner.current.run<unknown>(prep.job, (f) => { if (gen.current === mine) setProg(f); }).then((out) => {
      if (gen.current !== mine) return;
      setRes({ opts: e, value: prep.finish(out), plane: prep.plane, note: prep.note, seconds: (performance.now() - t0) / 1000, id: ++seq });
      setErr("");
    }, (x: Error) => {
      if (gen.current !== mine) return;
      if (x instanceof Cancelled) setErr("取消（条件・データが変わると再計算）");
      else {
        setErr(x.message);
        setRes(null);
      }
    }).finally(() => { if (gen.current === mine) setBusy(false); });
  };
  useEffect(() => {
    if (areasNeeded && !areas) return;
    const timer = window.setTimeout(start, 120);
    return () => window.clearTimeout(timer);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const v = res?.value;
  return (
    <div className="spatialView flex h-full min-h-0 flex-col gap-1" data-kind={o.kind} data-state={busy ? "running" : err ? "error" : res ? "done" : "idle"}>
      <Bar className="shrink-0 gap-2 text-xs">
        <b className="anKind">{AN_LABEL[o.kind]}</b>
        {res ? <Note className="anNote min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={res.note}>{res.note}・{res.seconds.toFixed(1)} 秒</Note> : <span className="flex-1" />}
        {busy ? (
          <span className="inline-flex items-center gap-1">
            <Spinner className="size-3.5" />計算中 {Math.round(prog * 100)}%
            <Button variant="ghost" size="xs" className="h-5 px-1.5" onClick={() => runner.current?.stop()}><XIcon />取消</Button>
          </span>
        ) : null}
      </Bar>
      {err ? <Notice tone={err.startsWith("取消") ? "info" : "bad"} className="anError shrink-0">{err}</Notice> : null}
      <div className={cn("min-h-0 flex-1", busy && res && "opacity-60")}>
        {!v ? (!err ? <div className="flex h-full"><div className="m-auto"><Spinner /></div></div> : null)
          : v.kind === "hotspot" || v.kind === "emerging" ? <CellsView p={p} r={r} res={res!} v={v} />
          : v.kind === "k" ? <KView v={v} />
          : v.kind === "knox" ? <KnoxView p={p} r={r} res={res!} v={v} />
          : v.kind === "mantel" ? <MantelView v={v} />
          : v.kind === "coloc" ? <CoView p={p} r={r} res={res!} v={v} />
          : v.kind === "items" ? <ItemsView p={p} r={r} res={res!} v={v} />
          : <CellsView p={p} r={r} res={res!} v={v} />}
      </div>
    </div>
  );
}

// ---- ホットスポット・エマージング（地図の格子） ----------------------------------------------------------------

function Legend({ groups }: { groups: LegendGroup[] }) {
  return (
    <div className="mapLegend absolute bottom-6 left-1.5 z-10 max-h-[70%] max-w-[60%] overflow-auto rounded-md border bg-card/95 px-2 py-1.5 text-[11px] shadow-xs">
      {groups.map((g, i) => (
        <div key={i} className="flex flex-col gap-0.5">
          {g.heat ? <div className="flex items-center gap-1"><span>少</span><span className="h-2 w-20 rounded-sm" style={{ background: heatCss() }} /><span>多</span></div>
            : g.items.map(([c, l], k) => <div key={k} className="flex items-center gap-1.5"><span className="size-2.5 shrink-0 rounded-sm" style={{ background: c }} /><span className="overflow-hidden text-ellipsis whitespace-nowrap">{l}</span></div>)}
        </div>
      ))}
    </div>
  );
}

function CellsView({ p, r, res, v }: { p: Panel; r?: st.PanelResult; res: Done; v: Extract<SpatialValue, { kind: "hotspot" | "emerging" }> }) {
  const c = v.cube;
  const [step, setStep] = useState(c.T - 1);
  // 新しい答え: 最後の区切りから
  useEffect(() => setStep(c.T - 1), [res.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = Math.max(0, Math.min(c.T - 1, step));
  const [focus, setFocus] = useState<number | null>(null);
  useEffect(() => setFocus(null), [res.id]);
  const { active, choose } = useChoose(p, r);
  const hot = v.kind === "hotspot";
  const layer = useMemo(() => cellLayer(res, hot ? s : 0), [res, hot ? s : 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const box = useRef<HTMLDivElement>(null);
  const ctl = useRef<PanelMap | null>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const [legend, setLegend] = useState<LegendGroup[]>([]);
  const [showLegend, setShowLegend] = useState(true);
  const pickRef = useRef((_hit: Hit | null, _add: boolean) => {});
  pickRef.current = (hit, add) => {
    if (!hit) {
      if (!add && st.selections.peek().some((x) => x.panel === p.id)) st.clearSelection(p.id);
      setFocus(null);
      return;
    }
    const l = hit.row;
    setFocus(l);
    let rows = cellRows(res, l, hot ? s : null);
    let label = hot ? `格子 ${l + 1}（${stepText(c, v.stepMs, s)}）` : `格子 ${l + 1}（${v.emerging ? patternName(v.emerging.pattern[l], v.emerging.hot[l]) : ""}）`;
    if (hot && !rows.length) {
      rows = cellRows(res, l, null);
      label = `格子 ${l + 1}（すべての時間）`;
    }
    choose(`cell:${l}:${hot ? s : ""}`, rows, label, add);
  };
  useEffect(() => {
    if (!box.current) return;
    ctl.current = new PanelMap(box.current, (hit, add) => pickRef.current(hit, add), (text, x, y) => setTip(text ? { text, x, y } : null));
    // 試すとき（e2e）: 格子 l を押したのと同じ
    (box.current as unknown as { __pick: unknown }).__pick = (l: number, add = false) => pickRef.current({ key: `${p.id}:cells`, row: l }, add);
    return () => { ctl.current?.dispose(); ctl.current = null; };
  }, []);
  const input = useMemo((): MapInput | null => (layer ? {
    key: `${p.id}:cells`, specs: [layer.spec], data: { columns: layer.columns, rows: layer.rows, at: res.id, text: "" }, looks: null, selected: NONE, areas: null,
  } : null), [layer]); // eslint-disable-line react-hooks/exhaustive-deps
  const lookKey = useCalmKey();
  const { tokens } = useLook();
  const marked = r?.marked ?? NONE;
  const cells = useMemo(() => cellsOfRows(res, marked, null), [res, marked]);
  useEffect(() => {
    if (!ctl.current || !input) return;
    setLegend(ctl.current.set([{ ...input }], String(res.id), String(res.id)));
    ctl.current.select(input.key, cells);
  }, [input, lookKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (input) ctl.current?.select(input.key, cells); }, [cells]); // eslint-disable-line react-hooks/exhaustive-deps
  const baseId = ms.baseMap.value;
  useEffect(() => { ctl.current?.setBase(baseId); }, [baseId]);
  const e = v.emerging;
  const series = !hot && e && focus !== null && focus < c.L ? Array.from(c.z.subarray(focus * c.T, (focus + 1) * c.T)) : null;
  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      <div className="relative min-h-[120px] flex-1 overflow-hidden rounded-md border">
        <div ref={box} className="panelMap anMap absolute inset-0" data-cells={c.L} />
        <div className="mapTools absolute top-1.5 right-1.5 z-10 flex gap-0.5 rounded-md border bg-card/90 p-0.5 shadow-xs">
          <Button variant={showLegend ? "secondary" : "ghost"} size="xs" className="h-6 px-1.5" aria-pressed={showLegend} onClick={() => setShowLegend(!showLegend)}>凡例</Button>
          <Button variant="ghost" size="xs" className="h-6 px-1.5" onClick={() => ctl.current?.home()}>全体</Button>
        </div>
        {showLegend && legend.length ? <Legend groups={legend} /> : null}
        {tip ? <div className="pointer-events-none absolute z-10 max-w-64 rounded border bg-popover px-2 py-1 text-xs whitespace-pre-wrap shadow" style={{ left: tip.x + 12, top: tip.y + 12 }}>{tip.text}</div> : null}
      </div>
      {hot ? (
        <div className="anSteps flex shrink-0 items-center gap-1.5 text-xs">
          <Button variant="outline" size="xs" className="h-6 px-1.5" aria-label="前の区切り" disabled={s <= 0} onClick={() => setStep(s - 1)}>◀</Button>
          <input type="range" className="min-w-0 flex-1" min={0} max={c.T - 1} value={s} aria-label="時間の区切り" onChange={(x) => setStep(Number(x.target.value))} />
          <Button variant="outline" size="xs" className="h-6 px-1.5" aria-label="次の区切り" disabled={s >= c.T - 1} onClick={() => setStep(s + 1)}>▶</Button>
          <span className="anStep shrink-0 tabular-nums">{stepText(c, v.stepMs, s)}（{s + 1} / {c.T}）</span>
        </div>
      ) : null}
      <Note className="shrink-0">
        {hot ? `格子 ${fmt(c.L)}・時間 ${fmt(c.T)} 区切り。この区切りのホット ${fmt(countLevel(c, s, 1))}・コールド ${fmt(countLevel(c, s, -1))}。格子を押すとその点の行を選択`
          : `格子 ${fmt(c.L)}・時間 ${fmt(c.T)} 区切り。格子を押すとその点の行を選択し、Gi* の推移を下に表示${c.T < 10 ? "（区切りが 10 未満のため傾向の判定は弱い）" : ""}`}
        {active ? "（再度押すと解除）" : ""}
      </Note>
      {series && focus !== null && e ? (
        <div className="anSeries max-h-[45%] shrink-0 overflow-auto">
          <div className="text-xs font-semibold">格子 {focus + 1}: {patternName(e.pattern[focus], e.hot[focus])}（傾向の z {fixed(e.trendZ[focus], 2)}・p {pText(e.trendP[focus])}）</div>
          <LineChart xs={c.starts} xName="時間" yName="Gi* の z" xFmt={(t) => stepText(c, v.stepMs, Math.round((t - c.starts[0]) / v.stepMs)).slice(5)}
            lines={[{ ys: series, color: tokens?.["--foreground"] ?? cssColor("--foreground"), label: "Gi* の z" }]} dots={Array.from(c.level.subarray(focus * c.T, (focus + 1) * c.T), (lv) => HOTSPOT[lv])}
            guides={[{ y: 1.645, label: "" }, { y: 1.96, label: "" }, { y: -1.645, label: "" }, { y: -1.96, label: "" }]} />
        </div>
      ) : null}
    </div>
  );
}

/** 区切り s のホット（sign 1）・コールド（−1）の格子の数。 */
function countLevel(c: { L: number; T: number; level: Int8Array }, s: number, sign: 1 | -1): number {
  let n = 0;
  for (let l = 0; l < c.L; l++) if (Math.sign(c.level[l * c.T + s]) === sign) n++;
  return n;
}

// ---- K 関数・マンテル（図だけ） -----------------------------------------------------------------------------

function KView({ v }: { v: Extract<SpatialValue, { kind: "k" }> }) {
  const { tokens } = useLook();
  const { k } = v;
  const b = v.bLabel || v.aLabel;
  const span = (r: [number, number]) => (r[0] === r[1] ? meters(r[0]) : `${meters(r[0])}〜${meters(r[1])}`);
  const km = k.r[k.r.length - 1] >= 5000;
  return (
    <div className="flex flex-col gap-1">
      <Summary>
        {k.above.map((r) => <li key={`a${r[0]}`}><b>{span(r)}</b> で、{v.aLabel} のまわりに {b} が偶然より<b>多数</b>（集中）</li>)}
        {k.below.map((r) => <li key={`b${r[0]}`}><b>{span(r)}</b> で、{v.aLabel} のまわりに {b} が偶然より<b>少数</b>（分散）</li>)}
        {!k.nsim ? <li>{NO_SIM}</li> : !k.above.length && !k.below.length ? <li>どの距離でも包絡線の中（偶然との区別不可）</li> : null}
      </Summary>
      <LineChart xs={k.r} xName={km ? "距離（km）" : "距離（m）"} yName="L(r) − r（m）" xFmt={km ? (x) => fmtNum(x / 1000) : fmtNum} lines={[{ ys: k.l, color: tokens?.["--s1"] ?? cssColor("--s1"), label: "L(r) − r（観測）" }]}
        band={k.nsim ? { lo: k.lo, hi: k.hi, label: `包絡線（${v.bLabel ? "種類の入れ替え" : "一様に配置した点"} ${fmt(k.nsim)} 回）` } : undefined} />
    </div>
  );
}

function MantelView({ v }: { v: Extract<SpatialValue, { kind: "mantel" }> }) {
  const m = v.mantel;
  return (
    <div className="flex flex-col gap-1">
      <Summary>
        <li>相関 r = <b>{fixed(m.r, 3)}</b>、p = <b>{pText(m.nsim ? m.p : null)}</b>（時刻の入れ替え {fmt(m.nsim)} 回、点 {fmt(m.n)}{m.n < m.total ? `。${fmt(m.total)} 点から抽出` : ""}）</li>
        <li>{!m.nsim ? NO_SIM : m.p <= 0.05 && m.r > 0 ? "近い場所どうしは近い時期に発生（正の相関が有意）" : "場所の離れ方と時間の離れ方に、偶然を超える相関なし"}</li>
      </Summary>
      <Scatter pts={m.sample} xName="場所の距離（km）" yName="時間の差（日）" />
    </div>
  );
}

// ---- ノックス・共起（押して選ぶ表） ---------------------------------------------------------------------------

function KnoxView({ p, r, res, v }: { p: Panel; r?: st.PanelResult; res: Done; v: Extract<SpatialValue, { kind: "knox" }> }) {
  const { knox } = v;
  const { active, choose } = useChoose(p, r);
  const ds = [...new Set(knox.cells.map((c) => c.ds))], dt = [...new Set(knox.cells.map((c) => c.dt))];
  const cell = (a: number, b: number) => knox.cells.find((c) => c.ds === a && c.dt === b)!;
  const best = [...knox.cells].sort((a, b) => a.p - b.p || b.ratio - a.ratio)[0];
  const days = (b: number) => fixed(b / 86400000, 2);
  return (
    <div className="flex flex-col gap-1">
      <Summary>
        <li>点 {fmt(knox.n)}・組 {fmt(knox.pairs)}・時刻の入れ替え {fmt(knox.nsim)} 回</li>
        {!knox.nsim ? <li>{NO_SIM}</li> : best && best.p <= 0.05 && best.ratio > 1 ? <li><b>{meters(best.ds)} 以内・{days(best.dt)} 日以内</b>の組が期待の {fixed(best.ratio, 2)} 倍（p = {pText(best.p)}）。近い場所・近い時期に<b>続けて発生</b></li> : <li>近い場所・近い時期の組は、偶然との区別不可</li>}
      </Summary>
      <div className={cn(TABLE_BOX, "knox max-h-none")}>
        <table className={cn(TABLE, "[&_td]:text-center [&_td]:align-top [&_td]:whitespace-nowrap [&_tbody_th]:static [&_tbody_th]:font-normal")}>
          <thead><tr><th>場所 ＼ 時間</th>{dt.map((b) => <th key={b}>{days(b)} 日以内</th>)}</tr></thead>
          <tbody>{ds.map((a) => <tr key={a}><th>{meters(a)} 以内</th>{dt.map((b) => {
            const c = cell(a, b);
            const key = `knox:${a}:${b}`;
            return (
              <td key={b} className={cn("click cursor-pointer hover:outline hover:outline-1", KNOX_TONE[knoxTone(c)] ?? "", active === key && "on outline outline-2 outline-foreground")} title={`観測 ${fmt(c.observed)}・期待 ${fixed(c.expected, 2)}。押すとこの組の点の行を選択`}
                onClick={(e) => choose(key, knoxRows(res, a, b), `${meters(a)}・${days(b)} 日以内の組`, e.ctrlKey || e.metaKey || e.shiftKey)}>
                <b className="block">{fixed(c.ratio, 2)} 倍</b><span className="note block text-[11px] text-muted-foreground">{fmt(c.observed)} / {fixed(c.expected, 1)}</span><span className="note block text-[11px] text-muted-foreground">p {pText(knox.nsim ? c.p : null)}</span>
              </td>
            );
          })}</tr>)}</tbody>
        </table>
      </div>
      <Note>マスは「観測 / 期待」と比。色は期待より多く p ≤ 0.1・0.05・0.01 ほど濃い。マスを押すと、場所も時間も近い組の点の行を選択</Note>
    </div>
  );
}

function CoView({ p, r, res, v }: { p: Panel; r?: st.PanelResult; res: Done; v: Extract<SpatialValue, { kind: "coloc" }> }) {
  const { co, names } = v;
  const { active, choose } = useChoose(p, r);
  const mods = useRef(false);
  const list = co.patterns.slice(0, 300);
  const on = active?.startsWith("co:") ? Number(active.slice(3)) : null;
  return (
    <div className="flex flex-col gap-1" onClickCapture={(e) => { mods.current = e.ctrlKey || e.metaKey || e.shiftKey; }}>
      <Summary>
        <li>点 {fmt(co.n)}・{co.patterns.length ? `${fmt(co.patterns.length)} 組が参加指数の下限を超過` : "参加指数の下限を超えた組なし"}{co.nsim ? `・種類の入れ替え ${fmt(co.nsim)} 回` : ""}</li>
        {co.note ? <li>{co.note}</li> : null}
      </Summary>
      {list.length ? (
        <Table head={["組", "参加指数", "参加率", "例", "p"]} active={on}
          onRow={(i) => {
            const label = list[i].types.map((t) => names[t]).join(" + ");
            choose(`co:${i}`, patternRows(res, i), `${label}（例の点）`, mods.current);
          }}
          rows={list.map((x) => [x.types.map((t) => names[t]).join(" + "), fixed(x.pi, 3), x.pr.map((y) => fixed(y, 2)).join("・"), fmt(x.instances), pText(x.p)])} />
      ) : null}
      <Note>参加指数 = 組の種類ごとの「例に入る点の割合」の最小値。行を押すと、その組の例の点の行を選択（例が多い組は先頭 3,000 例）</Note>
    </div>
  );
}

function ItemsView({ p, r, res, v }: { p: Panel; r?: st.PanelResult; res: Done; v: Extract<SpatialValue, { kind: "items" }> }) {
  const { items, names } = v;
  const [tab, setTab] = useState<"rules" | "sets" | "graph">("sets");
  const { active, choose } = useChoose(p, r);
  const label = (xs: number[]) => xs.map((x) => names[x]).join("・");
  const sets = items.sets.filter((x) => x.items.length > 1).slice(0, 300);
  const rules = items.rules.slice(0, 300);
  const pairs = items.sets.filter((x) => x.items.length === 2).map((x) => {
    const [a, b] = x.items;
    return [a, b, x.support / ((items.itemCounts[a] / items.baskets) * (items.itemCounts[b] / items.baskets))] as [number, number, number];
  }).filter((x) => x[2] > 1);
  const mods = useRef(false);
  const add = () => mods.current;
  const on = (prefix: string) => (active?.startsWith(prefix) ? Number(active.slice(prefix.length)) : null);
  return (
    <div className="flex flex-col gap-1" onClickCapture={(e) => { mods.current = e.ctrlKey || e.metaKey || e.shiftKey; }}>
      <Summary><li>まとまり {fmt(items.baskets)}・頻出の組 {fmt(sets.length)}・規則 {fmt(items.rules.length)}</li></Summary>
      <ToggleGroup type="single" variant="outline" size="sm" className="seg" value={tab} aria-label="表示方法" onValueChange={(t) => { if (t) setTab(t as typeof tab); }}>
        <ToggleGroupItem value="sets" className="px-3 text-xs">組</ToggleGroupItem>
        <ToggleGroupItem value="rules" className="px-3 text-xs">規則</ToggleGroupItem>
        <ToggleGroupItem value="graph" className="px-3 text-xs">リフトの図</ToggleGroupItem>
      </ToggleGroup>
      {tab === "sets" ? <Table head={["組", "まとまり", "支持度"]} active={on("set:")} onRow={(i) => choose(`set:${i}`, setRows(res, sets[i].items), `${label(sets[i].items)}（同時に含むまとまり）`, add())}
        rows={sets.map((x) => [label(x.items), fmt(x.count), fixed(x.support, 3)])} /> : null}
      {tab === "rules" ? <Table head={["条件部", "結論部", "支持度", "確信度", "リフト"]} active={on("rule:")} onRow={(i) => choose(`rule:${i}`, setRows(res, [...rules[i].from, ...rules[i].to]), `${label(rules[i].from)} → ${label(rules[i].to)}`, add())}
        rows={rules.map((x) => [label(x.from), label(x.to), fixed(x.support, 3), fixed(x.confidence, 3), fixed(x.lift, 2)])} /> : null}
      {tab === "graph" ? <LiftGraph names={names} counts={items.itemCounts} edges={pairs} /> : null}
      <Note>支持度 = その組を含むまとまりの割合。確信度 = 条件部を含むまとまりのうち結論部も含む割合。リフト = 確信度 ÷ 結論部のみの割合（1 超で共起の傾向）。行を押すと、その組を同時に含むまとまりの行を選択</Note>
    </div>
  );
}

// ---- 見え方の編集欄 ------------------------------------------------------------------------------------

/** 分析の種類ごとに要る欄（地図の画面の「分析」と同じ言葉）。 */
export function SpatialFields({ p, opts, setOpts, columns }: ViewFieldsProps) {
  const o = spatialOpts(opts);
  const set = (patch: Partial<SpatialOpts>) => {
    const next = { ...o, ...patch };
    // 既定と同じものは残さない（JSON を短く）
    const out: Record<string, unknown> = {};
    const d = spatialOpts({});
    for (const [k, x] of Object.entries(next)) if (x !== (d as unknown as Record<string, unknown>)[k] || k === "kind") out[k] = x;
    setOpts(out);
  };
  const a = st.results.value[p.id]?.answer;
  const rows = (a?.rows ?? []) as unknown[][];
  const cols = a?.columns ?? columns;
  const colOpts = columnOptions(columns.length ? columns : cols);
  const typeCol = o.typeCol;
  const values = typeCol && a ? valuesOf(a.columns, rows, typeCol) : [];
  const valueOpts: [string, string][] = values.map(([x, n]) => [x, `${x}（${fmt(n)}）`]);
  const tcol = a ? timeColumn(a.columns, rows, "", st.timeColumnOf(p.data)) : st.timeColumnOf(p.data);
  const time = tcol || "";
  // 重みは数の列だけ（地図の画面の「数える値」と同じ。文字の列は 0 になって何も出ない）
  const nums = a ? new Set(columnRoles(a.columns, rows).num) : null;
  const k = o.kind;
  const SIZES: [string, string][] = [["2", "2 種類まで"], ["3", "3 種類まで"], ["4", "4 種類まで"]];
  return (
    <>
      <Row label="分析" note={AN_HINT[k]}>
        <Choose value={k} label="分析" options={AN_ORDER.map((x) => [x, AN_LABEL[x]])} onChange={(x) => set({ kind: x as SpatialOpts["kind"] })} />
      </Row>
      {needsTime(o) || k === "items" ? (
        <Row label="時刻の列" note={time && !o.time ? `自動: ${time}` : undefined}>
          <Choose value={o.time} label="時刻の列" none="自動（データの日時の列）" options={colOpts} onChange={(x) => set({ time: x })} />
        </Row>
      ) : null}
      {k === "k" || k === "coloc" || k === "items" ? (
        <Row label="種類の列" note={!typeCol && k !== "k" ? "自動は、種類とみられる列を使用" : undefined}>
          <Choose value={typeCol} label="種類の列" none={k === "k" ? "なし" : "自動"} options={colOpts} onChange={(x) => set({ typeCol: x, a: "", b: "" })} />
        </Row>
      ) : null}
      {k === "k" ? (
        <>
          <Row label="A">
            <Choose value={o.a} label="A" none="すべての行" options={valueOpts} onChange={(x) => set({ a: x })} />
          </Row>
          <Row label="B" note="なしは A どうしの K 関数">
            <Choose value={o.b} label="B" none="なし（1 種類）" options={valueOpts.filter(([x]) => x !== o.a).map(([x, l]) => [`v:${x}`, l])} onChange={(x) => set({ b: x })} />
          </Row>
          <Row label="最大の距離" note="m。0 は自動（範囲の短い辺の 1/4）"><Num value={o.rmax} label="最大の距離" onChange={(x) => set({ rmax: x })} /></Row>
        </>
      ) : null}
      {k === "coloc" ? (
        <>
          <Row label="距離"><Num value={o.dist} label="距離" onChange={(x) => set({ dist: x })} /><span className="text-xs">m 以内</span></Row>
          <Row label="時間差" note="0 は時間を考慮しない"><Num value={o.dtDays} label="時間差" onChange={(x) => set({ dtDays: x })} /><span className="text-xs">日以内</span></Row>
          <Row label="参加指数"><Num value={o.minPI} label="参加指数の下限" step="0.05" onChange={(x) => set({ minPI: Math.min(1, x) })} /><span className="text-xs">以上</span></Row>
          <Row label="組の大きさ"><Choose value={String(o.maxSize)} label="組の大きさ" options={SIZES} onChange={(x) => set({ maxSize: Number(x) })} /></Row>
        </>
      ) : null}
      {k === "items" ? (
        <>
          <Row label="まとまり" note="同じ値の行を 1 つのまとまりとして集計（画像・地域・日など）">
            <Choose value={o.groupCol} label="まとまりの列" none="自動（画像 ID か日）" onChange={(x) => set({ groupCol: x })}
              options={[...colOpts, ...(time ? [[`${DAY_PREFIX}${time}`, `${time} の日`] as [string, string]] : [])]} />
          </Row>
          <Row label="支持度"><Num value={o.minSupport} label="支持度の下限" step="0.01" onChange={(x) => set({ minSupport: Math.min(1, x) })} /><span className="text-xs">以上</span></Row>
          <Row label="確信度"><Num value={o.minConfidence} label="確信度の下限" step="0.05" onChange={(x) => set({ minConfidence: Math.min(1, x) })} /><span className="text-xs">以上</span></Row>
          <Row label="組の大きさ"><Choose value={String(o.maxSize)} label="組の大きさ" options={SIZES} onChange={(x) => set({ maxSize: Number(x) })} /></Row>
        </>
      ) : null}
      {k === "knox" ? (
        <>
          <Row label="場所の近さ" note="m。カンマ区切り"><Words value={o.dsList} label="場所の近さ" onChange={(x) => set({ dsList: x })} /></Row>
          <Row label="時間の近さ" note="日。カンマ区切り"><Words value={o.dtList} label="時間の近さ" onChange={(x) => set({ dtList: x })} /></Row>
        </>
      ) : null}
      {k === "mantel" ? <Row label="点の上限" note="上限を超える場合は抽出して計算"><Num value={o.maxN} label="点の上限" min={10} step="1" onChange={(x) => set({ maxN: Math.floor(x) })} /></Row> : null}
      {k === "hotspot" || k === "emerging" ? (
        <>
          <Row label="格子">
            <Num value={o.cellKm} label="格子の大きさ" onChange={(x) => set({ cellKm: x })} /><span className="text-xs">km</span>
            <Choose value={o.shape} label="格子の形" options={[["hex", "六角形"], ["square", "四角"]]} onChange={(x) => set({ shape: x as "hex" | "square" })} />
          </Row>
          <Row label="時間の幅">
            <Num value={o.step} label="時間の幅" onChange={(x) => set({ step: x })} />
            <Choose value={o.stepUnit} label="時間の単位" options={[["day", "日"], ["hour", "時間"]]} onChange={(x) => set({ stepUnit: x as "day" | "hour" })} />
          </Row>
          <Row label="近さ" note="場所: km（0 は隣の格子）・時間: 前の区切りの数">
            <Num value={o.nearKm} label="場所の近さ" onChange={(x) => set({ nearKm: x })} /><span className="text-xs">km</span>
            <Num value={o.back} label="前の区切りの数" step="1" onChange={(x) => set({ back: Math.floor(x) })} /><span className="text-xs">区切り前まで</span>
          </Row>
          <Row label="重み" note="なしは件数"><Choose value={o.weight} label="重みの列" none="なし（件数）" options={nums ? colOpts.filter(([c]) => nums.has(c) || c === o.weight) : colOpts} onChange={(x) => set({ weight: x })} /></Row>
        </>
      ) : null}
      {k !== "items" && k !== "hotspot" && k !== "emerging" ? (
        <Row label="入れ替え" note="有意性の判定に使う回数（0 は判定なし）。シードが同じなら結果も同じ">
          <Num value={o.nsim} label="入れ替えの回数" step="1" onChange={(x) => set({ nsim: Math.floor(x) })} /><span className="text-xs">回・シード</span>
          <Num value={o.seed} label="シード" step="1" min={1} onChange={(x) => set({ seed: Math.floor(x) })} width="w-16" />
        </Row>
      ) : null}
      <Note className="pl-[6rem]">位置の列は自動（SHAPE・経度と緯度・地域の ID）。範囲は点を囲む形。期間・他のパネルの選択で絞り込んだ行で再計算</Note>
    </>
  );
}

