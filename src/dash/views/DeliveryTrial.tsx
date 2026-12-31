// 表示の部品「入手時間の試算」（MIKAGE の「撮像計画 ▸ 入手時間の試算」をダッシュボードで: どの衛星がどの地上局を使え、どの処理を
// 通って画像カタログに登録されるか）。上は衛星ごとの流れ（地上局・受信・工程・撮像から登録までの時間）、下は撮像 1 回ごとの帯。
// 地上局のチェックを外すと、その局なしで計算する（登録内容は変わらない）。対象は撮像の機会と同じ（ほかのパネルで選んだ関心地域、
// 地図で置いた点・描いた範囲）。TLE のない衛星は撮像の時刻を計算できないので、決めた時刻に撮ったものとして。帯の行を押すと、
// その回の道のりと、撮像範囲・地上軌跡を地図に。計算は src/orbit/delivery-trial.ts。見るだけ。
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, RefreshCwIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { type Delivery, spanText, wayTip } from "../../orbit/delivery";
import {
  type Flow, type Shot, type Stretch, assumedShots, dayClock, deliverShots, firstAt, flowKey, flowsOf, hourTicks, linesOf, minutesText, outKey, pathParts,
  receiveText, shortText, shotsOf, stepNames, stretchesOf, takenMs, typicalText, waitText,
} from "../../orbit/delivery-trial";
import { hasStations } from "../../orbit/load";
import { type ProcessStep, clockMinutes, hoursText } from "../../orbit/stations";
import { exportSystems } from "../../request/read";
import { type PlanOpts, pickSats, planOptsOf } from "../plan-views";
import { setViewLayer, viewSpec } from "../view-layers";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { useChosenTime } from "../ClockBar";
import { AimBar, PlanBusy, PlanOptsFields, kindColor, usePassLayer, usePlan, usePlanAim, usePlanInputs } from "./plan-common";

/** 一覧に出す回の上限（多ければ早い順）。 */
const MAX_ROWS = 500;
/** 大画面で計算し直す間（ミリ秒）。 */
const AGAIN_MS = 30 * 60_000;
const HOUR = 3600_000;
const DEFAULTS: Partial<PlanOpts> = { days: 7, clouds: false };
/** TLE のない衛星の撮像時刻の既定。 */
const ASSUMED = "10:00";

/** 帯の色: 受信、あとは工程の順（MIKAGE の画面と同じ。どの色覚でも隣どうしを見分けられる並び）。多い分は灰色（重ねると名前）。 */
const COLORS = [
  "bg-[#257de0] dark:bg-[#338ced]", "bg-[#f47230] dark:bg-[#e76624]", "bg-[#00b894] dark:bg-[#00a888]", "bg-[#f2a600] dark:bg-[#d28e05]",
  "bg-[#ee7fac] dark:bg-[#e24d8b]", "bg-[#008a17] dark:bg-[#0aac23]", "bg-[#6a4ce2] dark:bg-[#9887ef]", "bg-[#ec4647] dark:bg-[#eb6263]",
];
const MORE = "bg-[#8c8c8c]";
const WAIT = "bg-[#d6d9de] dark:bg-[#4a4a4a]";
const OFF = "bg-[#f0f1f3] bg-[repeating-linear-gradient(135deg,#70767e_0_1px,transparent_1px_4px)] dark:bg-[#2c2c2c] dark:bg-[repeating-linear-gradient(135deg,#a8a8a8_0_1px,transparent_1px_4px)]";
const colorOf = (kind: Stretch["kind"], step: string, names: string[]) => (kind === "wait" ? WAIT : kind === "off" ? OFF
  : COLORS[kind === "receive" ? 0 : names.indexOf(step) + 1] ?? MORE);

const assumedOf = (opts: Record<string, unknown>): string => (typeof opts.assumed === "string" && clockMinutes(opts.assumed) !== null ? opts.assumed : ASSUMED);

type Column = "imaged" | "satellite" | "target" | "station" | "registered" | "long" | "taken";

export function DeliveryTrial({ p, targets: rows, opts, wall }: ViewProps) {
  const owner = `delivery_trial:${p.id}`;
  const o = planOptsOf(opts, DEFAULTS);
  const source = usePlanInputs(o.catalog, true);
  const { inputs, network, networkError, version, error: loadError, reload } = source;
  /** 外した地上局（outKey）。 */
  const [without, setWithout] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState("");
  const [again, setAgain] = useState(0);
  const [sort, setSort] = useState<{ by: Column; desc: boolean }>({ by: "imaged", desc: false });
  const aim = usePlanAim(owner, rows);

  // 衛星ごとの流れ（通過を計算する衛星は、下ろせる地上局のあるものだけ）
  const picked = JSON.stringify([o.kinds, o.satellites]);
  const { flows, planned } = useMemo(() => {
    if (!inputs || !network) return { flows: [] as Flow[], planned: null };
    const system = new Map([...inputs.sats.map((s, i) => [s, inputs.systems[i]] as const), ...inputs.orbitless.map((s, i) => [s, inputs.orbitlessSystems[i]] as const)]);
    const sats = [...pickSats(inputs.sats, o), ...pickSats(inputs.orbitless, o)];
    const all = flowsOf(sats, sats.map((s) => system.get(s) ?? ""), network);
    const able = sats.filter((s, i) => s.tle1 && all.flows[all.of[i]].routes.length);
    return { flows: all.flows, planned: { ...inputs, sats: able, systems: able.map((s) => system.get(s) ?? "") } };
  }, [inputs, network, picked]); // eslint-disable-line react-hooks/exhaustive-deps
  const plan = usePlan(owner, { ...source, inputs: planned }, planned?.sats.length ? aim.targets : NONE, o, again);
  const { run, error } = plan;
  // 大画面は 30 分ごとに計算し直す（時間がたつと次の回が変わる）
  useEffect(() => {
    if (!wall) return;
    const t = setInterval(() => setAgain((n) => n + 1), AGAIN_MS);
    return () => clearInterval(t);
  }, [wall]);

  // 撮った回: 撮像の機会（同じ回のモード違いは 1 つ）と、TLE のない衛星を決めた時刻に撮ったもの
  const assumed = assumedOf(opts);
  const start = useMemo(() => run?.start ?? Date.now(), [run, version, again]);
  const shots = useMemo(() => {
    const place = new Map(flows.map((f, i) => [f.key, i]));
    const own = run ? shotsOf(run.result.opportunities, run.targets, run.sats.map((s) => place.get(flowKey(s)) ?? -1)).filter((s) => s.flow >= 0) : [];
    return [...assumedShots(flows, firstAt(start, clockMinutes(assumed)!)), ...own].sort((a, b) => a.imaged - b.imaged);
  }, [run, flows, start, assumed]);
  const tried = useMemo(() => deliverShots(shots, flows, without), [shots, flows, without]);
  const names = useMemo(() => stepNames(flows), [flows]);
  const span = Math.max(HOUR / 2, ...tried.flatMap((s) => (s.delivery ? [takenMs(s.delivery), takenMs(s.delivery, true)] : []))) * 1.02;
  const idOf = (s: Shot) => `${flows[s.flow].key}\n${s.target}\n${s.imaged}`;
  const shot = tried.find((s) => idOf(s) === chosen);
  useChosenTime(p, shot?.imaged ?? null, shot ? flows[shot.flow].name : "");
  usePassLayer(owner, "入手時間の試算", run, shot?.op ?? null, o.map);

  // 使える地上局を地図に（地図は地上局に寄せない）
  const stations = useMemo(() => [...new Map(flows.flatMap((f) => f.routes.map((r) => [r.station.id, r.station] as const))).values()], [flows]);
  const stationOwner = `${owner}:stations`;
  useEffect(() => () => setViewLayer(stationOwner, null), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!o.map || !stations.length) return setViewLayer(stationOwner, null);
    setViewLayer(stationOwner, {
      title: "地上局", fit: false, columns: ["SHAPE", "地上局", "種類"], rows: stations.map((g) => [`POINT (${g.lon} ${g.lat})`, g.name, "地上局"]),
      specs: [viewSpec("地上局", { draw: "point", color: "種類", icons: { 地上局: { color: "#0f766e" } } })],
    });
  }, [stations, o.map]); // eslint-disable-line react-hooks/exhaustive-deps

  const systems = useMemo(() => new Map(exportSystems().systems.map((s) => [s.system, s.label])), [inputs]);
  if (!hasStations()) return <Note className="m-auto text-center">地上局の表なし（管理者に連絡: 設定ファイルの groundStations）</Note>;
  const redo = <Button size="xs" variant="ghost" className="ml-auto" title="衛星カタログ・障害情報・地上局・処理の工程を再読み込みして再計算" disabled={source.loading} onClick={reload}><RefreshCwIcon />再計算</Button>;
  if (loadError || networkError) return <><Notice tone="bad">{loadError ? `衛星カタログの読み込みに失敗: ${loadError}` : networkError}</Notice><Bar>{redo}</Bar></>;
  if (!inputs || !network) return <div className="flex h-full"><div className="m-auto"><Spinner /></div></div>;

  const able = flows.filter((f) => f.routes.length);
  const unable = [...new Set(flows.filter((f) => !f.routes.length).map((f) => f.name))];
  const problems = [...inputs.problems.filter((x) => !inputs.orbitless.some((s) => x === `${s.name}: TLE なし`)), ...network.problems, ...(run?.result.problems ?? [])];
  const many = new Set(tried.map((s) => s.target).filter(Boolean)).size > 1;
  const guessed = able.some((f) => f.orbitless);
  const list = sorted(tried.slice(0, MAX_ROWS), flows, sort.by, sort.desc);
  const waits = tried.some((s) => s.delivery?.usual.legs.some((l) => l.start > l.ready));
  const toggle = (flow: Flow, station: string, on: boolean) => setWithout((had) => {
    const next = new Set(had);
    if (on) next.delete(outKey(flow, station));
    else next.add(outKey(flow, station));
    return next;
  });
  const result = (f: Flow): [string, string] => {
    const i = flows.indexOf(f);
    if (f.routes.every((r) => without.has(outKey(f, r.station.id)))) return ["", "使用する地上局なし"];
    if (!f.orbitless && !run) return ["", aim.targets.length ? "" : "対象を選択すると計算"];
    const [what, time] = typicalText(tried, i);
    // 見出しと同じ言葉は省く
    return [what.replace("撮像から登録まで", "").replace(/^（(.*)）$/, "$1"), time];
  };
  const head = (by: Column, text: ReactNode, title = "") => (
    <th className="px-1 font-normal whitespace-nowrap" title={title || undefined} aria-sort={sort.by === by ? (sort.desc ? "descending" : "ascending") : undefined}>
      <button type="button" className="inline-flex items-center gap-0.5 hover:text-primary" onClick={() => setSort({ by, desc: sort.by === by && !sort.desc })}>
        {text}{sort.by === by ? (sort.desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" />) : null}
      </button>
    </th>
  );
  return (
    <div className="deliveryTrial flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <AimBar owner={owner} what="入手時間の試算" aim={aim} wall={wall} />
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {problems.length ? <Note className="planProblems" title={problems.join("\n")}>読み込めなかった項目 {problems.length} 件（{problems.slice(0, 2).join("、")}{problems.length > 2 ? " …" : ""}）</Note> : null}
      <Bar className="trialSummary" data-start={run?.start} data-end={run?.end}>
        <span className="font-medium">衛星ごとの流れ</span>
        <Note>今から {o.days} 日{able.length && !wall ? "・地上局のチェックを外すと、その局なしで計算（登録内容は変わらない）" : ""}</Note>
        {redo}
      </Bar>
      {able.length ? (
        <div className="trialFlows max-h-[45%] shrink-0 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 z-[1] bg-card text-muted-foreground">
              <tr className="text-left [&_th]:px-1.5 [&_th]:font-normal [&_th]:whitespace-nowrap">
                <th>衛星</th><th>使用可能な地上局</th><th><Swatch className={COLORS[0]} />受信</th>
                {names.map((n) => <th key={n}><Swatch className={colorOf("step", n, names)} />{n}</th>)}
                <th>撮像から登録まで</th>
              </tr>
            </thead>
            <tbody>
              {able.map((f) => linesOf(f).map((line, k, lines) => {
                const steps = new Map(line.steps.map((s) => [s.name, s]));
                const [what, time] = result(f);
                return (
                  <tr key={`${f.key}\n${k}`} className={cn("trialFlow align-top", k === 0 && "border-t")} data-sat={f.name}>
                    {k === 0 ? (
                      <td className="px-1.5 py-0.5" rowSpan={lines.length}>
                        <span className="font-medium whitespace-nowrap"><Swatch className="rounded-full" style={{ background: kindColor(f.kind) }} />{f.name}</span>
                        <Note className="whitespace-nowrap">{[f.kind, f.system ? systems.get(f.system) ?? f.system : "システムなし", ...(f.orbitless ? ["TLE なし"] : [])].join("・")}</Note>
                      </td>
                    ) : null}
                    <td className="px-1.5 py-0.5">
                      {line.routes.map((r) => {
                        const tip = [`最低仰角 ${Math.round(r.station.minElevation * 10) / 10}°`, r.station.operator, r.station.note, r.link.satellite ? "この衛星のみに登録された地上局" : "システムに登録された地上局"].filter(Boolean).join("\n");
                        return (
                          <div key={r.station.id} className="trialStation" data-station={r.station.id} title={tip}>
                            {wall ? r.station.name : (
                              <Check checked={!without.has(outKey(f, r.station.id))} label={`${f.name} ${r.station.name}`} onChange={(on) => toggle(f, r.station.id, on)}>{r.station.name}</Check>
                            )}
                            {f.orbitless ? <Note>{waitText(r)}</Note> : null}
                          </div>
                        );
                      })}
                    </td>
                    <td className="px-1.5 py-0.5 whitespace-nowrap">{receiveText(line.routes)}</td>
                    {names.map((n) => <td key={n} className="px-1.5 py-0.5"><StepText step={steps.get(n)} /></td>)}
                    {k === 0 ? <td className="trialResult px-1.5 py-0.5 whitespace-nowrap" rowSpan={lines.length}><span className="text-sm font-semibold">{time}</span>{what ? <Note>{what}</Note> : null}</td> : null}
                  </tr>
                );
              }))}
            </tbody>
          </table>
        </div>
      ) : <Note className="m-auto">{flows.length ? "下ろせる地上局のある衛星なし" : "条件に合う衛星なし（「編集…」で種別・衛星を確認）"}</Note>}
      {unable.length ? <Note className="trialUnable">下ろせる地上局なし: {unable.join("、")}</Note> : null}
      <PlanBusy plan={plan} ready={Boolean(planned?.sats.length && aim.targets.length)} />
      {tried.length ? (
        <>
          <Bar className="trialLegend gap-x-3">
            <span className="font-medium">撮像 1 回ごとの見込み</span>
            <Key><Swatch className={WAIT} />受信が始まるまで</Key>
            {waits ? <Key><Swatch className={OFF} />稼働時間を待つ</Key> : null}
            <Key><span className="mr-1 inline-block h-3 w-0.5 bg-foreground align-middle" />登録（標準）</Key>
            <Key><span className="mr-1 inline-block h-0.5 w-4 bg-foreground/55 align-middle" />長めにかかった場合</Key>
            {guessed ? <Note>（仮定）: TLE のない衛星を {assumed} に撮像したと仮定</Note> : null}
          </Bar>
          <div className="trialShots min-h-24 flex-1 overflow-auto">
            <table className="w-full text-xs [&_td]:py-0.5 [&_td]:whitespace-nowrap">
              <thead className="sticky top-0 z-[1] bg-card text-muted-foreground">
                <tr className="text-left">
                  {head("imaged", "撮像")}{head("satellite", "衛星")}{many ? head("target", "対象") : null}{head("station", "地上局")}
                  <th className="w-full min-w-48 px-2 font-normal"><Ticks span={span} /></th>
                  {head("registered", "登録（標準）")}{head("long", "登録（長め）", "工程が長めにかかった場合")}{head("taken", "撮像から")}
                </tr>
              </thead>
              <tbody>
                {list.map((s) => {
                  const d = s.delivery;
                  const f = flows[s.flow];
                  const id = idOf(s);
                  const imaged = shortText(s.imaged);
                  return [
                    <tr key={id} data-time={s.imaged} data-sat={f.name} data-station={d?.station.id} data-registered={d?.usual.registered} data-long={d?.long.registered} aria-selected={chosen === id}
                      className={cn("trialShot cursor-pointer border-t hover:bg-muted/60", chosen === id && "bg-accent")} title={d ? wayTip(d) : undefined} onClick={() => setChosen(chosen === id ? "" : id)}>
                      <td className="px-1">{s.op !== null ? imaged : !d || d.waited ? `${imaged}（仮定）` : `受信 ${imaged}（仮定）`}</td>
                      <td className="px-1"><Swatch className="rounded-full" style={{ background: kindColor(f.kind) }} />{f.name}</td>
                      {many ? <td className="px-1">{s.target}</td> : null}
                      <td className="px-1">{d ? d.station.name : <span className="text-destructive">24 時間以内の受信なし</span>}</td>
                      <td className="px-2">{d ? <TimeBar d={d} span={span} names={names} /> : null}</td>
                      <td className="px-1">{d ? dayClock(d.usual.registered, d.imaged) : "—"}</td>
                      <td className="px-1">{d ? dayClock(d.long.registered, d.imaged) : "—"}</td>
                      <td className="px-1">{d ? spanText(takenMs(d)) : "—"}</td>
                    </tr>,
                    chosen === id ? <tr key={`${id}\npath`} className="bg-accent"><td colSpan={many ? 8 : 7} className="trialPath px-1 pb-1 text-muted-foreground !whitespace-normal">{pathParts(s, f.name).join(" → ")}</td></tr> : null,
                  ];
                })}
              </tbody>
            </table>
            {tried.length > MAX_ROWS ? <Note>早い順に {MAX_ROWS} 回まで（残りは、期間を短くするか衛星を絞り込むと表示）</Note> : null}
          </div>
        </>
      ) : run ? <Note>期間内に撮像の機会なし</Note> : null}
    </div>
  );
}

const NONE: never[] = [];

/** 並べ替え（受信できない回はいつも後ろ）。 */
function sorted(shots: Shot[], flows: Flow[], by: Column, desc: boolean): Shot[] {
  const value = (s: Shot): string | number | null => {
    const d = s.delivery;
    if (by === "imaged") return s.imaged;
    if (by === "satellite") return flows[s.flow].name;
    if (by === "target") return s.target;
    if (!d) return null;
    return by === "station" ? d.station.name : by === "registered" ? d.usual.registered : by === "long" ? d.long.registered : takenMs(d);
  };
  return shots.map((s) => [s, value(s)] as const).sort(([a, x], [b, y]) => {
    if (x === null || y === null) return x === y ? a.imaged - b.imaged : x === null ? 1 : -1;
    const c = typeof x === "number" ? x - (y as number) : x.localeCompare(y as string, "ja", { numeric: true });
    return (desc ? -c : c) || a.imaged - b.imaged;
  }).map(([s]) => s);
}

const Swatch = ({ className, style }: { className?: string; style?: { background: string } }) => (
  <span className={cn("mr-1 inline-block size-2.5 align-[-1px]", className)} style={style} />
);
const Key = ({ children }: { children: ReactNode }) => <span className="inline-flex items-center text-xs whitespace-nowrap text-muted-foreground">{children}</span>;

/** 工程 1 つの分と稼働時間（通らなければ「—」）。 */
function StepText({ step }: { step: ProcessStep | undefined }) {
  if (!step) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="whitespace-nowrap" title={step.source ? `統計の出典: ${step.source}` : undefined}>
      {minutesText(step)}{hoursText(step) ? <Note>{hoursText(step)}</Note> : null}
    </div>
  );
}

const STRETCH: Record<Stretch["kind"], (step: string) => string> = { wait: () => "受信が始まるまで", receive: () => "受信", off: (s) => `${s}の稼働時間を待つ`, step: (s) => s };

/** 撮像から登録までの帯（標準の時間。縦の線が登録、細い線は長めにかかったとき）。 */
function TimeBar({ d, span, names }: { d: Delivery; span: number; names: string[] }) {
  const at = (ms: number) => `${((ms - d.imaged) / span) * 100}%`;
  const [usual, long] = [d.usual.registered, d.long.registered];
  return (
    <div className="trialBar relative h-4">
      {stretchesOf(d).map((s) => (
        <span key={`${s.kind}${s.step}`} data-kind={s.kind} title={`${STRETCH[s.kind](s.step)} ${dayClock(s.start, d.imaged)}〜${dayClock(s.end, d.imaged)}（${spanText(s.end - s.start)}）`}
          className={cn("absolute top-1 h-2.5 min-w-0.5 border-r border-card", colorOf(s.kind, s.step, names))} style={{ left: at(s.start), width: `${((s.end - s.start) / span) * 100}%` }} />
      ))}
      {long > usual ? <span className="absolute top-[8px] h-0.5 bg-foreground/55" style={{ left: at(usual), width: `${((long - usual) / span) * 100}%` }} /> : null}
      <span className="absolute top-0.5 h-3.5 w-0.5 bg-foreground" style={{ left: at(usual) }} />
    </div>
  );
}

/** 帯の見出し: 撮像からの時間の目盛り。 */
function Ticks({ span }: { span: number }) {
  const ticks = hourTicks(span, 6);
  return (
    <div className="relative h-5" aria-label="撮像からの時間">
      {ticks.map((h) => {
        const x = (h * HOUR * 100) / span;
        return (
          <span key={h} className="absolute inset-y-0 border-l border-border pl-0.5 leading-5 whitespace-nowrap" style={x > 88 ? { right: `${100 - x}%`, borderLeft: 0, borderRightWidth: 1, paddingRight: 2 } : { left: `${x}%` }}>
            {h ? `${h} 時間` : "撮像"}
          </span>
        );
      })}
    </div>
  );
}

export function DeliveryTrialFields({ opts, setOpts }: ViewFieldsProps) {
  const o = planOptsOf(opts, DEFAULTS);
  const { inputs } = usePlanInputs(o.catalog);
  const assumed = assumedOf(opts);
  const own = (at: string) => (at === ASSUMED ? {} : { assumed: at });
  return (
    <>
      <PlanOptsFields opts={opts} setOpts={(v) => setOpts({ ...v, ...own(assumed) })} inputs={inputs} defaults={DEFAULTS} clouds={false} />
      <FieldRow label="撮像の時刻" note="TLE のない衛星は撮像の時刻を計算できないため、今後のこの時刻に撮像したと仮定して計算">
        <Input type="time" className="h-7 w-28 text-xs" value={assumed} aria-label="TLE のない衛星の撮像時刻" onChange={(e) => {
          const { assumed: _had, ...others } = opts;
          if (clockMinutes(e.target.value) !== null) setOpts({ ...others, ...own(e.target.value) });
        }} />
      </FieldRow>
    </>
  );
}
