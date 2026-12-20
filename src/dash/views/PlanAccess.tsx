// 表示の部品「撮像の機会」（MIKAGE の撮像計画の計算をこのページで: 地点・地域のこの先 N 日に撮れる回を衛星 × 時刻の帯と
// 一覧で。光学は雲量・太陽高度、SAR は入射角・左右）。対象はほかのパネルで選んだ関心地域、地図で置いた点・描いた範囲、
// 経度・緯度の文字。帯・行を押すと、その回の撮像範囲・地上軌跡・届く範囲をダッシュボードの地図に重ねる。見るだけ。
import { useEffect, useMemo, useRef, useState } from "react";
import { MapPinIcon, PenLineIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { Bar, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { PlanTarget } from "../../orbit/access";
import { PlanCancelled, stopPlan } from "../../orbit/run";
import { passShapes } from "../../orbit/scene";
import { offsetMs, timeText } from "../../core/zone";
import { askDraw, drawAsk, drawnOf, setDrawn, shapeText, stopDraw } from "../drawn";
import { SAT_KIND_COLORS } from "../templates";
import { dayTicks, lonLatOfText, opRow, planOptsOf, rowLabel, targetOfDrawn, targetOfRow, timelineLanes } from "../plan-views";
import { lineWkt, polygonWkt, setViewLayer, viewSpec } from "../view-layers";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { type PlanRun, PlanOptsFields, planFor, usePlanInputs } from "./plan-common";

const kindColor = (k: string) => SAT_KIND_COLORS[k] ?? "#64748b";
/** 一覧に出す機会の上限（多ければ早い順）。 */
const MAX_ROWS = 500;

export function PlanAccess({ p, targets: rows, opts, wall }: ViewProps) {
  const owner = `plan_access:${p.id}`;
  const o = planOptsOf(opts);
  const { inputs, error: loadError, reload } = usePlanInputs(o.catalog);
  const [run, setRun] = useState<PlanRun | null>(null);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<number | null>(null);
  const [typed, setTyped] = useState("");
  const drawn = drawnOf(owner);
  const how = drawAsk.value?.owner === owner ? drawAsk.value.kind : null;
  useEffect(() => () => {
    stopPlan(owner);
    stopDraw(owner);
    setViewLayer(owner, null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 対象: ほかのパネルで選んだ行（位置のあるもの）、なければ地図で置いた・描いた形
  const fromRows = useMemo(() => rows.map((t) => targetOfRow(t.row, rowLabel(t.row, t.id))).filter((t): t is PlanTarget => t !== null), [rows]);
  const targets = useMemo(() => {
    if (fromRows.length) return fromRows;
    const d = targetOfDrawn(drawn, drawn?.kind === "point" ? "地点" : "地域");
    return d ? [d] : [];
  }, [fromRows, drawn]);
  const noPlace = rows.length > 0 && !fromRows.length;
  const key = JSON.stringify([targets.map((t) => [t.label, t.center, t.points.length]), opts, Boolean(inputs)]);

  const go = async () => {
    if (!inputs || !targets.length) return;
    setError("");
    setChosen(null);
    setBusy(0.001);
    try {
      setRun(await planFor(owner, inputs, targets, o, (f) => setBusy(Math.max(0.001, f))));
    } catch (e) {
      if (!(e instanceof PlanCancelled)) setError((e as Error).message);
    } finally {
      setBusy(0);
    }
  };
  // 対象・見え方が変われば計算し直す
  const last = useRef("");
  useEffect(() => {
    if (!inputs || !targets.length || last.current === key) return;
    last.current = key;
    void go();
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // 選んだ回の撮像範囲・地上軌跡・届く範囲を地図に
  useEffect(() => {
    const op = run && chosen !== null ? run.result.opportunities[chosen] : null;
    if (!run || !op || !o.map) {
      setViewLayer(owner, null);
      return;
    }
    const sat = run.sats[op.satellite];
    const sh = passShapes(sat, run.targets[op.target], op);
    if (!sh) return setViewLayer(owner, null);
    const label = `${timeText(op.time)} ${sat.name}`;
    const out: unknown[][] = [];
    for (const ring of sh.scenes) out.push([polygonWkt([ring]), "撮像範囲", label]);
    const track = lineWkt(sh.track);
    if (track) out.push([track, "地上軌跡", label]);
    for (const r of sh.reach) {
      const w = lineWkt(r);
      if (w) out.push([w, "届く範囲の縁", label]);
    }
    setViewLayer(owner, {
      title: "撮像の機会", columns: ["SHAPE", "種類", "撮像の機会"], rows: out.filter((r) => r[0]),
      specs: [viewSpec("撮像の機会", { color: "種類", icons: { 撮像範囲: { color: kindColor(sat.kindName) }, 地上軌跡: { color: "#475569" }, 届く範囲の縁: { color: "#94a3b8" } } })],
    });
  }, [run, chosen, o.map]); // eslint-disable-line react-hooks/exhaustive-deps

  const place = () => {
    const pt = lonLatOfText(typed);
    if (pt) {
      setDrawn(owner, { kind: "point", point: pt });
      setTyped("");
    }
  };
  const ops = run?.result.opportunities ?? [];
  const lanes = useMemo(() => (run ? timelineLanes(ops, run.sats) : []), [run]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(() => (run ? ops.map((op, i) => opRow(op, i, run.sats, run.targets)).sort((a, b) => ops[a.index].time - ops[b.index].time).slice(0, MAX_ROWS) : []), [run]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const op of ops) {
      const k = run!.sats[op.satellite].kindName;
      c.set(k, (c.get(k) ?? 0) + 1);
    }
    return [...c].map(([k, n]) => `${k} ${n}`).join("・");
  }, [run]); // eslint-disable-line react-hooks/exhaustive-deps
  const squints = run?.sats.some((s) => s.maxSquint > 0) ?? false;
  const sars = ops.some((op) => run!.sats[op.satellite].sar);
  const many = (run?.targets.length ?? 0) > 1;

  return (
    <div className="planAccess flex h-full min-h-0 flex-col gap-1.5 text-sm">
      {!fromRows.length ? (
        <Bar className="planTarget">
          <Button size="xs" variant={how === "point" ? "default" : "outline"} className="placePoint" disabled={wall} title="ダッシュボードの地図のパネルで地点を置く（もう一度押すとやめる）"
            onClick={() => askDraw(owner, "point", "撮像の機会の地点")}><MapPinIcon />{how === "point" ? "置いている…" : "地図で置く"}</Button>
          <Button size="xs" variant={how === "polygon" ? "default" : "outline"} className="drawArea" disabled={wall} title="ダッシュボードの地図のパネルで範囲を描く（もう一度押すとやめる）"
            onClick={() => askDraw(owner, "polygon", "撮像の機会の範囲")}><PenLineIcon />{how === "polygon" ? "描いている…" : "地図で描く"}</Button>
          <Input className="h-7 w-40 text-xs" value={typed} aria-label="経度・緯度" placeholder="経度, 緯度（139.65, 35.28）" disabled={wall}
            onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") place(); }} onBlur={place} />
          {drawn ? <Button size="xs" variant="ghost" title="置いた点・描いた範囲を消す" onClick={() => setDrawn(owner, null)}><XIcon />消す</Button> : null}
          <Note className="drawnText">{drawn ? shapeText(drawn, drawn.kind === "point" ? "地点" : "範囲") : "ほかのパネルで関心地域を選ぶか、地図で置く・描く"}</Note>
        </Bar>
      ) : null}
      {noPlace ? <Note>選んだ行に位置（SHAPE・経度と緯度の列）なし</Note> : null}
      {loadError ? <Notice tone="bad">衛星カタログを読めない: {loadError}</Notice> : null}
      {inputs?.problems.length ? <Note className="planProblems" title={inputs.problems.join("\n")}>読めなかったもの {inputs.problems.length} 件（{inputs.problems.slice(0, 2).join("、")}{inputs.problems.length > 2 ? " …" : ""}）</Note> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {!inputs && !loadError ? <div className="m-auto"><Spinner /></div> : null}
      {busy ? (
        <Bar className="planBusy">
          <Spinner /><span className="text-xs">{run ? "計算し直し中" : "計算中"} {Math.round(busy * 100)}%</span>
          <Button size="xs" variant="ghost" onClick={() => stopPlan(owner)}>取消</Button>
        </Bar>
      ) : null}
      {run && !busy ? (
        <Bar className="planSummary" data-start={run.start} data-end={run.end}>
          <span className="planCount font-medium">{ops.length ? `撮像の機会 ${ops.length} 回（${counts}）` : "期間内に撮像の機会なし"}</span>
          <Note>{timeText(run.start)}〜{timeText(run.end)}・{new Set(run.sats.map((s) => s.name)).size} 機{run.clouds ? `・${run.clouds}` : ""}
            {run.result.outaged ? `・衛星の障害で除いた ${run.result.outaged} 回` : ""}{run.result.tooSoon ? `・発注に間に合わない ${run.result.tooSoon} 回` : ""}</Note>
          <Button size="xs" variant="ghost" className="ml-auto" title="衛星カタログ・障害情報を読み直して計算し直す" onClick={() => { reload(); last.current = ""; }}><RefreshCwIcon />計算し直す</Button>
        </Bar>
      ) : null}
      {run?.result.problems.length ? <Note title={run.result.problems.join("\n")}>{run.result.problems.slice(0, 2).join("、")}{run.result.problems.length > 2 ? " …" : ""}</Note> : null}
      {run && ops.length ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Timeline run={run} lanes={lanes} chosen={chosen} onChoose={setChosen} />
          <table className="planList mt-1 w-full text-xs [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
            <thead className="sticky top-0 bg-card text-muted-foreground">
              <tr className="text-left">
                <th className="px-1 font-normal">日時</th><th className="px-1 font-normal">衛星</th>{many ? <th className="px-1 font-normal">対象</th> : null}
                <th className="px-1 font-normal">オフナディア角</th>
                {sars ? <th className="px-1 font-normal" title="地表から見た衛星の視線と鉛直のなす角（SAR の明るさ・建物の倒れ込みが変わる）">入射角</th> : null}<th className="px-1 font-normal" title="衛星の進行方向に対して対象が右か左か、北行（昇交）か南行（降交）か">方向</th>
                {squints ? <th className="px-1 font-normal">前後の傾き</th> : null}
                <th className="px-1 font-normal">太陽高度</th><th className="px-1 font-normal">雲量</th><th className="px-1 font-normal">被覆</th>
              </tr>
            </thead>
            <tbody>
              {list.map((x) => (
                <tr key={x.index} data-op={x.index} data-time={ops[x.index].time} data-sat={run.sats[ops[x.index].satellite].name} data-mode={run.sats[ops[x.index].satellite].mode ?? ""} aria-selected={chosen === x.index}
                  className={`planRow cursor-pointer border-t hover:bg-muted/60 ${chosen === x.index ? "bg-accent" : ""}`} onClick={() => setChosen(chosen === x.index ? null : x.index)}>
                  <td className="px-1 whitespace-nowrap">{x.time}</td>
                  <td className="px-1"><span className="mr-1 inline-block size-2 rounded-full" style={{ background: kindColor(x.kind) }} />{x.satellite}</td>
                  {many ? <td className="px-1">{x.target}</td> : null}
                  <td className="px-1" title={`入射角 ${x.incidence}・距離 ${x.range}`}>{x.offNadir}</td>
                  {sars ? <td className="px-1">{x.incidence}</td> : null}<td className="px-1 whitespace-nowrap">{x.side}</td>
                  {squints ? <td className="px-1">{x.squint}</td> : null}
                  <td className="px-1">{x.sun}</td><td className="px-1">{x.cloud}</td><td className="px-1">{x.cover}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {ops.length > MAX_ROWS ? <Note>早い {MAX_ROWS} 回まで（期間を短くするか、衛星を絞る）</Note> : null}
        </div>
      ) : null}
    </div>
  );
}

const ROW = 18;
const HEAD = 16;
const LABEL = 110;

/** 衛星 × 時刻の帯（MIKAGE の撮像計画の時間軸と同じ: 1 行 1 衛星、帯は撮る回。押すとその回）。 */
function Timeline({ run, lanes, chosen, onChoose }: { run: PlanRun; lanes: ReturnType<typeof timelineLanes>; chosen: number | null; onChoose: (i: number | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(320, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const ops = run.result.opportunities;
  const plot = width - LABEL - 6;
  const x = (t: number) => LABEL + ((Math.min(run.end, Math.max(run.start, t)) - run.start) / (run.end - run.start)) * plot;
  const ticks = dayTicks(run.start, run.end, offsetMs());
  const height = HEAD + lanes.length * ROW + 2;
  return (
    <div ref={box} className="planTimeline w-full">
      <svg width={width} height={height} role="img" aria-label="撮像の機会の時間軸" className="block select-none">
        {lanes.map((l, i) => (
          <g key={l.key}>
            {i % 2 ? <rect x={0} y={HEAD + i * ROW} width={width} height={ROW} className="fill-muted/50" /> : null}
            <text x={4} y={HEAD + i * ROW + 13} className="fill-foreground text-[11px]">{l.label.length > 16 ? `${l.label.slice(0, 15)}…` : l.label}</text>
          </g>
        ))}
        {ticks.map((t) => (
          <g key={t.x}>
            <line x1={LABEL + t.x * plot} x2={LABEL + t.x * plot} y1={HEAD - 4} y2={height} className="stroke-border" />
            <text x={LABEL + t.x * plot + 2} y={11} className="fill-muted-foreground text-[10px]">{t.label}</text>
          </g>
        ))}
        {lanes.map((l, i) => l.bars.map((bar) => {
          const k = bar[0];
          const op = ops[k];
          const sat = run.sats[op.satellite];
          const on = chosen !== null && bar.includes(chosen);
          const cloudy = !sat.sar && op.cloud !== null && op.cloud !== undefined && op.cloud > 50;
          const modes = bar.map((j) => run.sats[ops[j].satellite].mode).filter(Boolean);
          return (
            <rect key={k} data-op={k} data-ops={bar.join(" ")} className="planBar cursor-pointer" x={x(op.time) - (on ? 3 : 2)} y={HEAD + i * ROW + 3} width={on ? 6 : 4} height={ROW - 6} rx={1}
              fill={kindColor(sat.kindName)} fillOpacity={cloudy ? 0.35 : 1} stroke={on ? "currentColor" : "none"} strokeWidth={on ? 1.5 : 0}
              onClick={() => onChoose(on ? null : k)}>
              <title>{`${timeText(op.time)} ${sat.name}${modes.length ? `（${modes.join("・")}）` : ""}・オフナディア角 ${Math.round(op.offNadir)}°${op.cloud !== null && op.cloud !== undefined && !sat.sar ? `・雲量 ${Math.round(op.cloud)}%` : ""}${run.targets.length > 1 ? `・${run.targets[op.target].label}` : ""}`}</title>
            </rect>
          );
        }))}
      </svg>
    </div>
  );
}

export function PlanAccessFields({ opts, setOpts }: ViewFieldsProps) {
  const o = planOptsOf(opts);
  const { inputs } = usePlanInputs(o.catalog);
  return <PlanOptsFields opts={opts} setOpts={setOpts} inputs={inputs} />;
}
