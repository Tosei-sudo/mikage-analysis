// 撮像計画の表示の部品（撮像の機会・次に撮れる日）で共通: 衛星を読む、計算をワーカーで流して雲量の予報を付ける、
// 見え方の編集欄（期間・種別・衛星・オフナディア角・日照・雲量・地図）。
import { useEffect, useState } from "react";
import { Check, FieldRow, Note } from "@/components/app";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { PlanResult, PlanTarget } from "../../orbit/access";
import { type PlanInputs, catalogLabels, loadSatellites } from "../../orbit/load";
import { bareSats } from "../../orbit/plan-job";
import { runPlan } from "../../orbit/run";
import type { SatelliteSpec } from "../../orbit/satellites";
import { applyClouds, fetchClouds, placesFor } from "../../orbit/weather";
import { DEFAULT_PLAN_OPTS, PLAN_DAYS, type PlanOpts, pickSats, planOptsOf, planOptsValue } from "../plan-views";
import type { ViewFieldsProps } from "../ViewPanels";

const DAY = 86400_000;

/** 衛星カタログの衛星を読む（読み直しは reload）。 */
export function usePlanInputs(catalog: number): { inputs: PlanInputs | null; error: string; reload: () => void } {
  const [inputs, setInputs] = useState<PlanInputs | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let off = false;
    setError("");
    loadSatellites({ catalog, force: tick > 0 }).then((v) => { if (!off) setInputs(v); }).catch((e: Error) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [catalog, tick]);
  return { inputs, error, reload: () => setTick((t) => t + 1) };
}

export interface PlanRun {
  result: PlanResult;
  /** 計算した衛星（結果の satellite の番号はこの並び）。 */
  sats: SatelliteSpec[];
  targets: PlanTarget[];
  start: number;
  end: number;
  /** 雲量の予報の様子（「Open-Meteo の雲量予報」・取れなかった理由）。 */
  clouds: string;
}

async function askJson(url: string): Promise<unknown> {
  const r = await fetch(url, { credentials: "omit" });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}

/** 撮像の機会を計算し（ワーカー）、光学の機会に雲量の予報を付ける。 */
export async function planFor(owner: string, inputs: PlanInputs, targets: PlanTarget[], o: PlanOpts, progress: (f: number) => void): Promise<PlanRun> {
  const sats = pickSats(inputs.sats, o);
  if (!sats.length) throw new Error(inputs.sats.length ? "条件に合う衛星なし（「編集…」で種別・衛星を確かめる）" : "衛星なし");
  const now = Date.now();
  const start = now;
  const end = now + o.days * DAY;
  const systems = sats.map((s) => inputs.systems[inputs.sats.indexOf(s)] ?? "");
  const result = await runPlan(owner, {
    sats: bareSats(sats), systems, outageRows: inputs.outageRows, kindsValue: inputs.kindsValue, targets, now,
    options: { start, end, maxOffNadir: o.maxOffNadir, daylight: o.daylight, minSunElevation: o.minSun, now, stations: inputs.stations },
  }, progress);
  let clouds = "";
  const cfg = inputs.clouds;
  if (o.clouds && cfg && cfg.url) {
    const places = placesFor(result.opportunities, sats, targets, now);
    if (places.length) {
      try {
        const forecasts = await fetchClouds(cfg, places, askJson);
        applyClouds(result.opportunities, sats, targets, forecasts);
        clouds = `${cfg.label}の雲量予報`;
      } catch (e) {
        clouds = `雲量の予報を取得できない（${(e as Error).message}）`;
      }
    }
  } else if (o.clouds && cfg && !cfg.url) clouds = "雲量の予報はファイル（MIKAGE が読む）: この部品では見ない";
  return { result, sats, targets, start, end, clouds };
}

/** 見え方の編集欄（撮像計画の部品で共通）。 */
export function PlanOptsFields({ opts, setOpts, defaults, inputs, cloudMax }: Pick<ViewFieldsProps, "opts" | "setOpts"> & {
  defaults?: Partial<PlanOpts>; inputs: PlanInputs | null; cloudMax?: boolean;
}) {
  const o = planOptsOf(opts, defaults);
  const set = (patch: Partial<PlanOpts>) => setOpts(planOptsValue({ ...o, ...patch }, defaults));
  const kinds = inputs?.kinds.names ?? ["光学", "SAR", "IR"];
  const catalogs = catalogLabels();
  return (
    <div className="planOpts flex flex-col">
      {catalogs.length > 1 ? (
        <FieldRow label="衛星カタログ">
          <NativeSelect size="sm" value={String(o.catalog)} aria-label="衛星カタログ" onChange={(e) => set({ catalog: Number(e.target.value) })}>
            {catalogs.map((c, i) => <NativeSelectOption key={c} value={String(i)}>{c}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      <FieldRow label="期間">
        <NativeSelect size="sm" value={String(o.days)} aria-label="期間" onChange={(e) => set({ days: Number(e.target.value) })}>
          {PLAN_DAYS.map((d) => <NativeSelectOption key={d} value={String(d)}>今から {d} 日</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="種別" note="なにも選ばなければすべて">
        {kinds.map((k) => (
          <Check key={k} checked={o.kinds.includes(k)} label={`種別 ${k}`} onChange={(v) => set({ kinds: v ? [...o.kinds, k] : o.kinds.filter((x) => x !== k) })}>{k}</Check>
        ))}
      </FieldRow>
      <FieldRow label="衛星" note="衛星名・シリーズ・別名（カンマ区切り。空はすべて）">
        <Input className="h-7 min-w-0 flex-1 text-xs" value={o.satellites} aria-label="衛星で絞る" placeholder="WorldView, ASNARO" onChange={(e) => set({ satellites: e.target.value })} />
      </FieldRow>
      <FieldRow label="オフナディア角">
        <Input className="h-7 w-20 text-xs" type="number" min={0} max={80} step={1} value={o.maxOffNadir ?? ""} aria-label="オフナディア角の上限" placeholder="衛星の上限"
          onChange={(e) => set({ maxOffNadir: e.target.value === "" ? null : Number(e.target.value) })} />
        <Note>° 以下（空は衛星の上限）</Note>
      </FieldRow>
      <FieldRow label="日照条件">
        <NativeSelect size="sm" value={o.daylight} aria-label="日照条件" onChange={(e) => set({ daylight: e.target.value as PlanOpts["daylight"] })}>
          <NativeSelectOption value="optical">日中だけ撮る衛星は日中のみ</NativeSelectOption>
          <NativeSelectOption value="none">考慮なし</NativeSelectOption>
        </NativeSelect>
        {o.daylight === "optical" ? (
          <>
            <Input className="h-7 w-16 text-xs" type="number" min={-18} max={90} step={1} value={o.minSun} aria-label="太陽高度の下限" onChange={(e) => set({ minSun: Number(e.target.value) })} />
            <Note>° 以上の太陽高度</Note>
          </>
        ) : null}
      </FieldRow>
      <FieldRow label="雲量">
        <Check checked={o.clouds} label="雲量の予報を見る" onChange={(v) => set({ clouds: v })}>雲量の予報を見る</Check>
        {cloudMax && o.clouds ? (
          <>
            <Input className="h-7 w-16 text-xs" type="number" min={0} max={100} step={5} value={o.cloudMax} aria-label="雲量の上限" onChange={(e) => set({ cloudMax: Number(e.target.value) })} />
            <Note>% 以下なら撮れるとみなす（光学）</Note>
          </>
        ) : null}
      </FieldRow>
      <FieldRow label="地図">
        <Check checked={o.map} label="地図に重ねる" onChange={(v) => set({ map: v })}>ダッシュボードの地図に重ねる</Check>
      </FieldRow>
    </div>
  );
}

export { DEFAULT_PLAN_OPTS };
