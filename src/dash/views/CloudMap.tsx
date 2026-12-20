// 表示の部品「雲量マップ」（MIKAGE の「雲量マップ」ドックと同じ: 地図の表示範囲を最大 20 × 20 点で雲量の予報を取り、
// 時刻ごとに色を塗る。スライダー・前後・再生・今）。塗った格子はダッシュボードの地図のパネルに重ねる（地図は寄せない）。
// 予報のサービス（設定ファイルの cloudForecast.url）はこのページが直接聞く。予報ファイル（file・folder）は MIKAGE が読む
// （表示の窓口 mikage/view/cloud_map/grid。MIKAGE から開いたときだけ）。見るだけ。
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { mikage } from "../../core/mikage";
import { configRaw } from "../../orbit/load";
import { FRAME_MS, type CloudStyle, STYLE_LABELS, gridPlaces, mapGrid, nearestIndex } from "../../orbit/cloud-grid";
import { type CloudForecastConfig, DEFAULT_CLOUD_FORECAST, FORECAST_DAYS, PAST_DAYS, cloudForecastOf, fetchClouds } from "../../orbit/weather";
import {
  type CloudMapData, type CloudOpts, cellRows, cloudOptsOf, cloudOptsValue, dataOfForecasts, dataOfWindow, frameText, legendGradient, legendItems, movedAway,
  sourceText, statusText,
} from "../cloud-views";
import { mapExtent, setViewLayer, viewSpec } from "../view-layers";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";

/** 大画面で取り直す間隔（予報は 1 時間ごと）。 */
const WALL_MS = 60 * 60_000;

/** 設定ファイルの雲量の予報（使わないなら null。書いていなければ MIKAGE と同じ既定）。 */
function cloudConfig(): CloudForecastConfig | null {
  const raw = configRaw();
  if (!raw) return null;
  return "cloudForecast" in raw ? cloudForecastOf(raw.cloudForecast) : DEFAULT_CLOUD_FORECAST;
}

async function askJson(url: string): Promise<unknown> {
  const r = await fetch(url, { credentials: "omit" });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}

export function CloudMap({ p, opts, wall, call }: ViewProps) {
  const owner = `cloud_map:${p.id}`;
  const o = cloudOptsOf(opts);
  const config = useMemo(cloudConfig, []);
  const viaMikage = mikage.on && mikage.views;
  const box = mapExtent.value;
  const [data, setData] = useState<CloudMapData | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(o.play);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const asked = useRef(0);
  const usable = Boolean(config && (config.url || viaMikage));

  const load = async () => {
    const at = mapExtent.peek();
    if (!config || !at || !usable) return;
    const n = ++asked.current;
    setBusy(true);
    setError("");
    try {
      let got: CloudMapData;
      if (config.url) {
        const grid = mapGrid(...at);
        const forecasts = await fetchClouds(config, gridPlaces(grid), askJson, () => n !== asked.current, o.past);
        got = dataOfForecasts(grid, forecasts, config.label, at);
      } else {
        got = dataOfWindow(await call("grid", { box: at }), at);
      }
      if (n !== asked.current) return;
      if (!got.times.length) throw new Error("雲量予報の値なし");
      setData(got);
      setIndex(nearestIndex(got.times, Date.now()));
    } catch (e) {
      if (n === asked.current) setError(`雲量予報の取得に失敗: ${(e as Error).message}`);
    } finally {
      if (n === asked.current) setBusy(false);
    }
  };

  // はじめは地図の表示範囲で取る（地図のパネルが表示範囲を知らせてから）。過去分を変えたら取り直す
  const haveBox = box !== null;
  useEffect(() => { if (haveBox) void load(); }, [haveBox, o.past]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wall) return;
    const t = setInterval(() => void load(), WALL_MS);
    return () => clearInterval(t);
  }, [wall, o.past]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { asked.current++; setViewLayer(owner, null); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!playing || !data || data.times.length < 2) return;
    const t = setInterval(() => setIndex((i) => (i + 1) % data.times.length), FRAME_MS);
    return () => clearInterval(t);
  }, [playing, data]);

  // 地図: 1 時刻の格子を塗る（地図は寄せない: 地図の表示範囲から取ったもの）
  const shown = data ? Math.max(0, Math.min(index, data.times.length - 1)) : 0;
  useEffect(() => {
    if (!data) return;
    const cells = cellRows(data, shown, o.style);
    setViewLayer(owner, {
      title: "雲量マップ", columns: cells.columns, rows: cells.rows, looks: cells.fills.map((fill) => ({ fill })), fit: false, legend: legendItems(o.style),
      specs: [viewSpec("雲量マップ", { opacity: 1 })],
    });
  }, [data, shown, o.style]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (i: number) => {
    setPlaying(false);
    if (data) setIndex(((i % data.times.length) + data.times.length) % data.times.length);
  };
  const n = data?.times.length ?? 0;
  return (
    <div className="cloudMap flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <Note className="cloudSource">{sourceText(config, viaMikage)}</Note>
      {!box && usable ? <Note className="cloudNoMap">ダッシュボードに地図のパネルを置くと、その表示範囲の雲量を重ねる</Note> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {data ? (
        <>
          <Bar className="cloudTime" data-index={shown} data-count={n} data-at={data.times[shown]} data-playing={playing ? "1" : "0"}>
            <Button size="xs" variant="outline" className="cloudPrev" title="前の時刻" aria-label="前の時刻" onClick={() => go(shown - 1)}><ChevronLeftIcon /></Button>
            <input type="range" className="cloudSlider min-w-24 flex-1 accent-primary" min={0} max={Math.max(0, n - 1)} step={1} value={shown} aria-label="時刻"
              onChange={(e) => go(Number(e.target.value))} />
            <Button size="xs" variant="outline" className="cloudNext" title="次の時刻" aria-label="次の時刻" onClick={() => go(shown + 1)}><ChevronRightIcon /></Button>
            <Button size="xs" variant={playing ? "secondary" : "outline"} className="cloudPlay" title={`時刻を進める（${FRAME_MS / 1000} 秒ごと）`}
              onClick={() => setPlaying(!playing)}>{playing ? <PauseIcon /> : <PlayIcon />}{playing ? "停止" : "再生"}</Button>
            <Button size="xs" variant="outline" className="cloudNow" title="今に最も近い予報の時刻" onClick={() => go(nearestIndex(data.times, Date.now()))}>今</Button>
          </Bar>
          <div className="cloudWhen font-medium">{frameText(data, shown)}</div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="cloudLegend h-3 w-40 rounded-sm border" style={{ background: legendGradient(o.style) }} title={STYLE_LABELS[o.style]} />
            <Note>0〜100 %（{STYLE_LABELS[o.style]}）</Note>
          </div>
          <Note className="cloudStatus">{statusText(data)}</Note>
          {movedAway(data.box, box) ? <Note className="cloudMoved">地図の範囲が変わった（「取得」で今の範囲を取り直す）</Note> : null}
        </>
      ) : busy ? <div className="m-auto"><Spinner /></div> : null}
      {usable ? (
        <Bar className="mt-auto">
          <Button size="xs" variant="ghost" className="cloudLoad" title="地図の表示範囲で雲量の予報を取り直す" disabled={busy || !box} onClick={() => void load()}>
            <RefreshCwIcon />取得
          </Button>
          {busy && data ? <Spinner /> : null}
        </Bar>
      ) : null}
    </div>
  );
}

export function CloudMapFields({ opts, setOpts }: ViewFieldsProps) {
  const o = cloudOptsOf(opts);
  const set = (patch: Partial<CloudOpts>) => setOpts(cloudOptsValue({ ...o, ...patch }));
  const config = cloudConfig();
  return (
    <div className="cloudOpts flex flex-col">
      <FieldRow label="表示">
        <NativeSelect size="sm" value={o.style} aria-label="表示" onChange={(e) => set({ style: e.target.value as CloudStyle })}>
          {(Object.keys(STYLE_LABELS) as CloudStyle[]).map((k) => <NativeSelectOption key={k} value={k}>{STYLE_LABELS[k]}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      {config?.url ? (
        <FieldRow label="過去分" note={`サービスに問い合わせるとき、今日より前の日数（予報は ${FORECAST_DAYS} 日先まで）`}>
          <Input className="h-7 w-20 text-xs" type="number" min={0} max={PAST_DAYS} step={1} value={o.past} aria-label="過去分"
            onChange={(e) => set({ past: Math.max(0, Math.min(PAST_DAYS, Math.trunc(Number(e.target.value) || 0))) })} />
          <Note>日前から</Note>
        </FieldRow>
      ) : null}
      <FieldRow label="再生">
        <Check checked={o.play} label="開いたら再生" onChange={(v) => set({ play: v })}>開いたら再生（大画面向け）</Check>
      </FieldRow>
    </div>
  );
}
