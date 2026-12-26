// 表示の部品「天空図」（MIKAGE の見通しのドックの天空図と同じ: 見通しの対象から見た空、上が北・中心が真上・外周が地平線）。
// 窓（点が見える方向）を青、期間の撮像機会を点で（窓に入る回は橙、窓の外は灰）。窓と撮像機会は MIKAGE が見通しの計算で出す
// （mikage/view/sky。tsudo 2026-12-20 「MIKAGE に計算させる」）。ページは描いて一覧にするだけ。見るだけ。
import { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { timeText } from "../../core/zone";
import {
  SKY_MAX_DAYS, type SkyAnswer, type SkyOpts, type SkyPass, angleText, satelliteNames, shownPasses, skyOptsOf, skyOptsValue, skySummary, skyXY,
  windowPath, wayText,
} from "../sky-views";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { useChosenTime } from "../ClockBar";
import { usePlanInputs } from "./plan-common";

/** 大画面で計算し直す間隔。 */
const WALL_MS = 30 * 60_000;
/** 図の大きさ（viewBox）と、外周の半径。 */
const SIZE = 240;
const R = SIZE / 2 - 18;
const WINDOW = "rgba(37, 99, 235, 0.35)";
const INSIDE = "#ea580c";
const OUTSIDE = "#9aa5b1";

const keyOf = (p: SkyPass) => `${p.time}/${p.satellite}`;
const most = (state: Record<string, unknown> | null) => (typeof state?.maxDays === "number" ? state.maxDays : SKY_MAX_DAYS);

export function Sky({ p, targets, opts, wall, call, state }: ViewProps) {
  const o = skyOptsOf(opts, most(state));
  const target = targets[0]?.id ?? "";
  const [answer, setAnswer] = useState<SkyAnswer | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  /** 「計算し直す」を押した（MIKAGE が対象・建物を読み直す。期間・衛星を変えたときは読んだものを使う）。 */
  const fresh = useRef(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const list = useRef<HTMLTableSectionElement>(null);
  const ask = JSON.stringify({ target, days: o.days, kinds: o.kinds, satellites: satelliteNames(o.satellites) });
  useEffect(() => {
    if (!target) return;
    let off = false;
    setBusy(true);
    setError("");
    const again = fresh.current;
    fresh.current = false;
    call<SkyAnswer>("sky", { ...JSON.parse(ask), start: Date.now(), ...(again ? { fresh: true } : {}) })
      .then((a) => { if (!off) { setAnswer(a); setChosen(null); } })
      .catch((e: Error) => { if (!off) { setError(e.message); setAnswer(null); } })
      .finally(() => { if (!off) setBusy(false); });
    return () => { off = true; };
  }, [ask, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wall) return;
    const t = setInterval(() => setTick((x) => x + 1), WALL_MS);
    return () => clearInterval(t);
  }, [wall]);

  const shown = useMemo(() => (answer ? shownPasses(answer.passes, o) : []), [answer, o.outside, o.sunInside]); // eslint-disable-line react-hooks/exhaustive-deps
  const pass = chosen === null ? undefined : answer?.passes.find((x) => keyOf(x) === chosen);
  useChosenTime(p, pass?.time ?? null, pass?.satellite ?? "");
  const squints = Boolean(answer?.passes.some((p) => p.squint !== "—"));
  const overlaps = shown.some((p) => p.overlap);
  const choose = (k: string) => {
    const next = chosen === k ? null : k;
    setChosen(next);
    if (next) list.current?.querySelector(`[data-key="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" });
  };
  if (!target) return <Note>見通しの対象を選ぶ</Note>;
  const when = answer ? `${timeText(answer.start).slice(0, 16)}〜${timeText(answer.end).slice(0, 16)}` : "";
  // 点: 窓の外を下に、選んだ回をいちばん上に
  const dots = answer ? [...answer.passes].sort((a, b) => Number(a.inside) - Number(b.inside) || Number(keyOf(a) === chosen) - Number(keyOf(b) === chosen)) : [];
  return (
    <div className="sky flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <div className="flex items-center gap-2">
        <Note className="skyTarget min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={answer?.window.text}>
          {answer ? `${answer.target.name}（高さ ${answer.target.height} m${answer.target.opening ? `・${answer.target.opening}` : "・屋外"}）` : "計算中…"}
        </Note>
        {busy ? <Spinner /> : null}
        <Button size="xs" variant="ghost" title="建物・開口部・衛星を MIKAGE が読み直して計算" onClick={() => { fresh.current = true; setTick((x) => x + 1); }} disabled={busy}><RefreshCwIcon />計算し直す</Button>
      </div>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {answer?.target.closed ? <Notice tone="warn">開口部は「閉」と記録されている（開いているときの窓）</Notice> : null}
      {answer ? (
        <>
          <Note className="skySummary" data-start={answer.start} data-end={answer.end}>{skySummary(answer, o, when)}</Note>
          <div className="flex min-h-0 flex-1 flex-wrap gap-2 overflow-auto">
            <svg className="skyChart w-[min(100%,260px)] shrink-0 self-start" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img"
              aria-label={`天空図: ${answer.window.text}`}>
              <title>天空図: 点から見た空（上が北、中心が真上、外周が地平線）。青は点が見える方向（窓）、橙は窓に入る撮像機会、灰は窓の外の撮像機会</title>
              <g fill="none" stroke="currentColor" strokeOpacity={0.3}>
                {[0, 30, 60].map((e) => <circle key={e} cx={SIZE / 2} cy={SIZE / 2} r={(R * (90 - e)) / 90} />)}
                {[0, 90, 180, 270].map((az) => {
                  const [x, y] = skyXY(SIZE / 2, R, az, 0);
                  return <line key={az} x1={SIZE / 2} y1={SIZE / 2} x2={x} y2={y} />;
                })}
              </g>
              <path className="skyWindow" d={windowPath(answer.window.rows, SIZE / 2, R)} fill={WINDOW} data-rows={answer.window.rows.length} />
              <g fontSize={10} fill="currentColor" fillOpacity={0.7} textAnchor="middle" dominantBaseline="middle">
                {([["北", 0], ["東", 90], ["南", 180], ["西", 270]] as const).map(([t, az]) => {
                  const [x, y] = skyXY(SIZE / 2, R + 10, az, 0);
                  return <text key={t} x={x} y={y}>{t}</text>;
                })}
                {[30, 60].map((e) => {
                  const [x, y] = skyXY(SIZE / 2, R, 45, e);
                  return <text key={e} x={x} y={y} fontSize={8}>{e}°</text>;
                })}
              </g>
              {dots.map((p) => {
                const [x, y] = skyXY(SIZE / 2, R, p.azimuth, p.elevation);
                const k = keyOf(p);
                const sel = k === chosen;
                return (
                  <circle key={k} className="skyDot cursor-pointer" data-key={k} data-inside={p.inside ? "1" : "0"} cx={x} cy={y} r={sel ? 6 : p.inside ? 4 : 3}
                    fill={p.inside ? INSIDE : OUTSIDE} stroke={sel ? "currentColor" : "white"} strokeWidth={sel ? 2 : 1} onClick={() => choose(k)}>
                    <title>{`${timeText(p.time).slice(0, 16)} ${p.satellite}・方位 ${Math.round(p.azimuth)}°・仰角 ${Math.round(p.elevation)}°${p.inside ? "" : "（窓の外）"}`}</title>
                  </circle>
                );
              })}
            </svg>
            <div className="min-w-[16rem] flex-1">
              {shown.length ? (
                <table className="skyList w-full text-xs [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
                  <thead className="sticky top-0 bg-card text-muted-foreground">
                    <tr className="text-left">
                      <th className="px-1 font-normal">日時</th><th className="px-1 font-normal">衛星</th><th className="px-1 font-normal">方向</th>
                      <th className="px-1 font-normal">入射角</th><th className="px-1 font-normal">方位</th>
                      {squints ? <th className="px-1 font-normal">前後</th> : null}
                      <th className="px-1 font-normal">奥行き</th><th className="px-1 font-normal">日差し</th>
                      {overlaps ? <th className="px-1 font-normal">重なり</th> : null}
                    </tr>
                  </thead>
                  <tbody ref={list}>
                    {shown.map((p) => {
                      const k = keyOf(p);
                      return (
                        <tr key={k} data-key={k} data-time={p.time} data-sat={p.satellite} data-inside={p.inside ? "1" : "0"} aria-selected={chosen === k}
                          className={`skyRow cursor-pointer border-t hover:bg-muted/60 ${chosen === k ? "bg-accent" : ""} ${p.inside ? "" : "text-muted-foreground"}`}
                          onClick={() => choose(k)} title={p.inside ? "押すと天空図でこの回を示す" : "窓の外"}>
                          <td className="px-1">{timeText(p.time).slice(0, 16)}</td>
                          <td className="px-1"><span className="mr-1 inline-block size-2 rounded-full" style={{ background: p.inside ? INSIDE : OUTSIDE }} />{p.satellite}</td>
                          <td className="px-1">{wayText(p)}</td>
                          <td className="px-1" title={p.edge ? "窓の縁から 1° 以内。軌道の誤差で外れることがある" : undefined}>{angleText(p)}</td>
                          <td className="px-1">{Math.round(p.azimuth)}°</td>
                          {squints ? <td className="px-1">{p.squint}</td> : null}
                          <td className="px-1">{p.inside ? p.depth : "窓の外"}</td>
                          <td className="px-1">{p.sun || "—"}</td>
                          {overlaps ? <td className="px-1" title="点と同じ距離に、衛星に向いた建物の面（屋根・壁）がある。SAR では同じ画素に重なって写る">{p.overlap || "—"}</td> : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <Note className="skyNone">{answer.passes.length ? "窓に入る回なし（「編集…」で窓の外の回も一覧に出せる）" : "期間内の撮像機会なし"}</Note>
              )}
              <Note className="mt-1 block">{answer.window.text}・衛星 {answer.satellites} 機</Note>
            </div>
          </div>
        </>
      ) : !error ? <div className="m-auto"><Spinner /></div> : null}
    </div>
  );
}

export function SkyFields({ opts, setOpts }: ViewFieldsProps) {
  const o = skyOptsOf(opts);
  const { inputs } = usePlanInputs(0);
  const set = (patch: Partial<SkyOpts>) => setOpts(skyOptsValue({ ...o, ...patch }));
  const kinds = inputs?.kinds.names ?? ["光学", "SAR", "IR"];
  return (
    <div className="skyOpts flex flex-col">
      <FieldRow label="期間">
        <NativeSelect size="sm" value={String(o.days)} aria-label="期間" onChange={(e) => set({ days: Number(e.target.value) })}>
          {Array.from({ length: SKY_MAX_DAYS }, (_, i) => i + 1).map((d) => <NativeSelectOption key={d} value={String(d)}>今から {d} 日</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="種別" note="なにも選ばなければすべて">
        {kinds.map((k) => (
          <Check key={k} checked={o.kinds.includes(k)} label={`種別 ${k}`} onChange={(v) => set({ kinds: v ? [...o.kinds, k] : o.kinds.filter((x) => x !== k) })}>{k}</Check>
        ))}
      </FieldRow>
      <FieldRow label="衛星" note="衛星名・別名（カンマ区切り。空はすべて）">
        <Input className="h-7 min-w-0 flex-1 text-xs" value={o.satellites} aria-label="衛星で絞る" placeholder="SAR-Y1, OPT-X2" onChange={(e) => set({ satellites: e.target.value })} />
      </FieldRow>
      <FieldRow label="一覧">
        <Check checked={o.outside} label="窓の外の回も一覧に" onChange={(v) => set({ outside: v })}>窓の外の回も一覧に</Check>
        <Check checked={o.sunInside} label="中まで日が差す回だけ" onChange={(v) => set({ sunInside: v })}>光学は中まで日が差す回だけ</Check>
      </FieldRow>
    </div>
  );
}
