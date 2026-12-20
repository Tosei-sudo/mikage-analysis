// 表示の部品「次に撮れる日」（高度化: 関心地域ごとに、次の撮像の機会までの時間を光学・SAR 別に。光学は雲量の予報を
// 見込む）。地域はこのパネルのデータ（関心地域の表）の行で、ほかのパネルの選択で絞る。ダッシュボードの地図の地域を
// 待ちの長さで塗る。計算は撮像の機会と同じ（MIKAGE の撮像計画の計算をこのページで）。見るだけ。
import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Bar, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import type { PlanTarget } from "../../orbit/access";
import { PlanCancelled, stopPlan } from "../../orbit/run";
import { dayText, timeText } from "../../core/zone";
import { type AreaNext, type NextShot as Shot, WAIT_CLASSES, WAIT_COLORS, nextShots, planOptsOf, rowLabel, targetOfRow, waitClassOf, waitOf, waitText } from "../plan-views";
import { polygonWkt, setViewLayer, viewSpec } from "../view-layers";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { type PlanRun, PlanOptsFields, planFor, usePlanInputs } from "./plan-common";

/** 一度に計算する地域の上限（多ければ選んで絞る）。 */
export const MAX_AREAS = 200;
/** 大画面で計算し直す間（ミリ秒）。 */
const AGAIN_MS = 30 * 60_000;
const DEFAULTS = { days: 7 };

type By = "any" | "optical" | "sar";
const BY: [By, string][] = [["any", "早いほう（光学・SAR）"], ["optical", "光学"], ["sar", "SAR"]];
type Order = "wait" | "soon" | "name";
const ORDERS: [Order, string][] = [["wait", "待ちの長い順"], ["soon", "早い順"], ["name", "名前の順"]];

const byOf = (v: unknown): By => (v === "optical" || v === "sar" ? v : "any");

export function NextShot({ p, r, scope, column, opts, wall }: ViewProps) {
  const owner = `next_shot:${p.id}`;
  const o = planOptsOf(opts, DEFAULTS);
  const by = byOf(opts.by);
  const { inputs, error: loadError, reload } = usePlanInputs(o.catalog);
  const [run, setRun] = useState<(PlanRun & { shapes: string[] }) | null>(null);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState("");
  const [order, setOrder] = useState<Order>("wait");
  const [chosen, setChosen] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => () => {
    stopPlan(owner);
    setViewLayer(owner, null);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 地域: このパネルのデータの行（選択で絞る）で形のあるもの
  const a = r?.answer;
  const areas = useMemo(() => {
    if (!a) return { targets: [] as PlanTarget[], shapes: [] as string[], total: 0, noShape: 0 };
    const id = a.columns.indexOf(column);
    const shapeAt = a.columns.findIndex((c) => /^SHAPE$/i.test(c));
    const targets: PlanTarget[] = [];
    const shapes: string[] = [];
    let total = 0;
    let noShape = 0;
    for (const row of a.rows) {
      const key = id >= 0 && row[id] !== null && row[id] !== undefined ? String(row[id]) : "";
      if (scope && !scope.has(key)) continue;
      total++;
      if (targets.length >= MAX_AREAS) continue;
      const obj = Object.fromEntries(a.columns.map((c, i) => [c, row[i]]));
      const t = targetOfRow(obj, rowLabel(obj, key));
      if (!t) {
        noShape++;
        continue;
      }
      targets.push(t);
      shapes.push(shapeAt >= 0 && typeof row[shapeAt] === "string" ? String(row[shapeAt]) : "");
    }
    return { targets, shapes, total, noShape };
  }, [a, scope, column]);
  const key = JSON.stringify([areas.targets.map((t) => [t.label, t.center]), opts, Boolean(inputs), now]);

  const go = async () => {
    if (!inputs || !areas.targets.length) return;
    setError("");
    setBusy(0.001);
    try {
      const shapes = areas.shapes;
      const done = await planFor(owner, inputs, areas.targets, o, (f) => setBusy(Math.max(0.001, f)));
      setRun({ ...done, shapes });
    } catch (e) {
      if (!(e instanceof PlanCancelled)) setError((e as Error).message);
    } finally {
      setBusy(0);
    }
  };
  const last = useRef("");
  useEffect(() => {
    if (!inputs || !areas.targets.length || last.current === key) return;
    last.current = key;
    void go();
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // 大画面は 30 分ごとに計算し直す（時間がたつと次の回が変わる）
  useEffect(() => {
    if (!wall) return;
    const t = setInterval(() => setNow(Date.now()), AGAIN_MS);
    return () => clearInterval(t);
  }, [wall]);

  const next = useMemo(() => (run ? nextShots(run.result.opportunities, run.sats, run.targets.length, run.start, o.cloudMax) : []), [run, o.cloudMax]);
  const sorted = useMemo(() => {
    const at = run?.start ?? 0;
    const w = (x: AreaNext) => waitOf(x, by, at) ?? Number.POSITIVE_INFINITY;
    const list = [...next];
    if (order === "name") list.sort((x, y) => run!.targets[x.target].label.localeCompare(run!.targets[y.target].label, "ja", { numeric: true }));
    else list.sort((x, y) => (order === "wait" ? w(y) - w(x) : w(x) - w(y)));
    return list;
  }, [next, order, by, run]);

  // 地図: 地域を待ちの長さで塗る
  useEffect(() => {
    if (!run || !o.map) {
      if (!o.map) setViewLayer(owner, null);
      return;
    }
    const rows: unknown[][] = next.map((x) => {
      const t = run.targets[x.target];
      const shape = run.shapes[x.target] || polygonWkt(t.rings ?? []) || `POINT (${t.center[0]} ${t.center[1]})`;
      const wait = waitOf(x, by, run.start);
      return [shape, t.label, waitClassOf(wait), x.optical ? timeText(x.optical.time) : "期間内なし", x.sar ? timeText(x.sar.time) : "期間内なし"];
    });
    const title = by === "any" ? "次に撮れる日" : `次に撮れる日（${BY.find((b) => b[0] === by)![1]}）`;
    setViewLayer(owner, {
      title, columns: ["SHAPE", "地域", "次に撮れるまで", "光学", "SAR"], rows,
      specs: [viewSpec(title, { color: "次に撮れるまで", opacity: 0.85, icons: Object.fromEntries(WAIT_CLASSES.map((c) => [c, { color: WAIT_COLORS[c] }])) })],
      selected: chosen === null ? undefined : new Set([chosen]),
    });
  }, [run, next, by, o.map, chosen]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!a) return <div className="m-auto"><Spinner /></div>;
  const cell = (s: Shot | null, at: number, cloudy = 0) => {
    const wait = s ? s.time - at : null;
    const c = waitClassOf(wait);
    return (
      <div className="flex min-w-0 items-start gap-1" data-wait={c} data-time={s ? s.time : undefined}>
        <span className="mt-1 inline-block size-2 shrink-0 rounded-full" style={{ background: WAIT_COLORS[c] }} />
        {s ? (
          <div className="min-w-0">
            <div className="whitespace-nowrap">{dayText(s.time).slice(5).replace("-", "/")} {timeText(s.time).slice(11, 16)}</div>
            <Note className="overflow-hidden text-ellipsis whitespace-nowrap" title={`${s.satellite}${s.cloud !== null ? `・雲量 ${s.cloud}%` : ""}`}>{waitText(wait!)}・{s.satellite}</Note>
            {cloudy ? <Note>雲で見送り {cloudy} 回</Note> : null}
          </div>
        ) : (
          <div><span className="text-destructive">期間内なし</span>{cloudy ? <Note>雲で見送り {cloudy} 回</Note> : null}</div>
        )}
      </div>
    );
  };
  return (
    <div className="nextShot flex h-full min-h-0 flex-col gap-1.5 text-sm">
      {loadError ? <Notice tone="bad">衛星カタログを読めない: {loadError}</Notice> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {!areas.total ? <Note>関心地域なし（このパネルのデータに行がないか、ほかのパネルの選択に当たる地域なし）</Note> : null}
      {areas.total > MAX_AREAS ? <Note>関心地域が多い（{areas.total} か所）: はじめの {MAX_AREAS} か所まで。ほかのパネルで選ぶか、データで絞る</Note> : null}
      {areas.noShape ? <Note>形のない地域 {areas.noShape} か所は除外</Note> : null}
      {busy ? (
        <Bar className="planBusy"><Spinner /><span className="text-xs">計算中 {Math.round(busy * 100)}%</span>
          <Button size="xs" variant="ghost" onClick={() => stopPlan(owner)}>取消</Button></Bar>
      ) : null}
      {run && !busy ? (
        <Bar className="nextSummary" data-start={run.start} data-end={run.start + o.days * 86_400_000}>
          <span className="font-medium">関心地域 {run.targets.length} か所</span>
          <Note>今から {o.days} 日・{new Set(run.sats.map((s) => s.name)).size} 機{run.clouds ? `・${run.clouds}（${o.cloudMax}% 以下なら撮れるとみなす）` : ""}{run.result.outaged ? `・衛星の障害で除いた ${run.result.outaged} 回` : ""}</Note>
          <NativeSelect size="sm" className="ml-auto" value={order} aria-label="並べ方" onChange={(e) => setOrder(e.target.value as Order)}>
            {ORDERS.map(([v, l]) => <NativeSelectOption key={v} value={v}>{l}</NativeSelectOption>)}
          </NativeSelect>
          <Button size="xs" variant="ghost" title="衛星カタログ・障害情報を読み直して計算し直す" onClick={() => { reload(); setNow(Date.now()); }}><RefreshCwIcon />計算し直す</Button>
        </Bar>
      ) : null}
      {run && !busy ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="nextList w-full text-xs">
            <thead className="sticky top-0 bg-card text-muted-foreground">
              <tr className="text-left"><th className="px-1 font-normal">関心地域</th><th className="px-1 font-normal">光学（雲を見込む）</th><th className="px-1 font-normal">SAR</th></tr>
            </thead>
            <tbody>
              {sorted.map((x) => (
                <tr key={x.target} data-area={x.target} data-label={run.targets[x.target].label} aria-selected={chosen === x.target}
                  className={`nextRow cursor-pointer border-t align-top hover:bg-muted/60 ${chosen === x.target ? "bg-accent" : ""}`} onClick={() => setChosen(chosen === x.target ? null : x.target)}>
                  <td className="px-1 py-0.5 font-medium">{run.targets[x.target].label}</td>
                  <td className="px-1 py-0.5">{cell(x.optical, run.start, x.cloudy)}</td>
                  <td className="px-1 py-0.5">{cell(x.sar, run.start)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1 flex flex-wrap gap-2">
            {WAIT_CLASSES.map((c) => <span key={c} className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"><span className="inline-block size-2 rounded-full" style={{ background: WAIT_COLORS[c] }} />{c}</span>)}
          </div>
        </div>
      ) : null}
      {!inputs && !loadError ? <div className="m-auto"><Spinner /></div> : null}
    </div>
  );
}

export function NextShotFields({ opts, setOpts, ...rest }: ViewFieldsProps) {
  const o = planOptsOf(opts, DEFAULTS);
  const { inputs } = usePlanInputs(o.catalog);
  const by = byOf(opts.by);
  return (
    <>
      <PlanOptsFields opts={opts} setOpts={(v) => setOpts({ ...v, ...(by !== "any" ? { by } : {}) })} inputs={inputs} defaults={DEFAULTS} cloudMax {...rest} />
      <FieldRow label="地図の色">
        <NativeSelect size="sm" value={by} aria-label="地図の色の決め方" onChange={(e) => {
          const { by: _b, ...others } = opts;
          setOpts(e.target.value === "any" ? others : { ...others, by: e.target.value });
        }}>
          {BY.map(([v, l]) => <NativeSelectOption key={v} value={v}>{l}の待ち</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
    </>
  );
}
