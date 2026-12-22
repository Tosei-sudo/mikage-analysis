// 表示の部品「雲量マップ」（MIKAGE の「雲量マップ」ドックと同じ色・時刻の送り方: スライダー・前後・再生・今）。
// 予報の元の格子を 1 時刻ずつ全体で読み（cloud-source.ts）、1 枚の画像としてダッシュボードの地図・3D マップのパネルに重ねる。
// 地図を動かしても取り直さない。予報は、組織の予報ファイル（MIKAGE が読む。表示の窓口 mikage/view/cloud_map。MIKAGE から開いた
// ときだけ）か NOAA の GFS（ページが直接読む）。点でしか聞けない予報サービスは、地図の表示範囲を最大 20 × 20 点で。見るだけ。
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { mikage } from "../../core/mikage";
import { configRaw } from "../../orbit/load";
import { FRAME_MS, type CloudStyle, STYLE_LABELS, nearestIndex } from "../../orbit/cloud-grid";
import { askGfs } from "../../orbit/gfs";
import { type CloudForecastConfig, DEFAULT_CLOUD_FORECAST, FORECAST_DAYS, PAST_DAYS, cloudForecastOf } from "../../orbit/weather";
import { FrameStore, fileSource, gfsSource, pointSource } from "../cloud-source";
import {
  type CloudOpts, type CloudSource, cloudOptsOf, cloudOptsValue, frameText, legendGradient, legendItems, movedAway, rasterOf, sourceText, statusText, wayOf,
} from "../cloud-views";
import { MAPS } from "../model";
import * as st from "../state";
import { mapExtent, setViewLayer } from "../view-layers";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { Num } from "./common";

/** 大画面で取り直す間隔（予報は 1 時間ごと）。 */
const WALL_MS = 60 * 60_000;
/** スライダーが止まってから読むまで（ms）。 */
const SETTLE_MS = 150;
/** 再生で先に読んでおく時刻の数と、読めない時刻をとばすまで（ms）。 */
const AHEAD = 3;
const SKIP_MS = 5_000;
/** 読んだ格子（1 時刻 約 1 MB）を覚えておく量。ダッシュボードの雲量マップで共通。 */
const frames = new FrameStore(256 * 1024 * 1024);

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

const wait = (ms: number, then: () => void) => {
  const t = setTimeout(then, ms);
  return () => clearTimeout(t);
};

export function CloudMap({ p, opts, wall, call, blob }: ViewProps) {
  const owner = `cloud_map:${p.id}`;
  const o = cloudOptsOf(opts);
  const config = useMemo(cloudConfig, []);
  const viaMikage = mikage.on && mikage.views;
  const box = mapExtent.value;
  const hasMap = st.layout.value.panels.some((x) => MAPS.has(x.kind));
  const [source, setSource] = useState<CloudSource | null>(null);
  const [index, setIndex] = useState(0);
  // 地図に出ている時刻（読んでいる間は前の時刻のまま）
  const [shown, setShown] = useState<{ source: CloudSource; index: number; values: Uint8Array } | null>(null);
  const [playing, setPlaying] = useState(o.play);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [frameError, setFrameError] = useState("");
  // NOAA に届かず、設定のサービスに点で聞いている理由
  const [instead, setInstead] = useState("");
  // 同じ時刻をもう一度押したら読み直す
  const [again, setAgain] = useState(0);
  const asked = useRef(0);
  const usable = Boolean(config && (config.url || viaMikage));
  const way = config ? (instead ? "points" : wayOf(config)) : null;

  const load = async () => {
    if (!config || !usable) return;
    const n = ++asked.current;
    const gone = () => n !== asked.current;
    const points = async () => {
      const at = mapExtent.peek();
      return at ? pointSource(config, at, askJson, gone, o.past) : null;
    };
    setBusy(true);
    setError("");
    try {
      let got: CloudSource | null;
      let why = "";
      if (wayOf(config) === "file") {
        got = await fileSource(() => call("info"), async (q) => new Uint8Array(await (await blob("frame", q)).arrayBuffer()));
      } else if (wayOf(config) === "gfs") {
        try {
          got = await gfsSource(askGfs, Date.now(), o.past);
        } catch (e) {
          why = (e as Error).message;
          got = await points();
        }
      } else {
        got = await points();
      }
      if (gone()) return;
      setInstead(why);
      if (!got) {
        if (why) setError(`NOAA GFS の取得に失敗: ${why}`);
        return;
      }
      if (!got.times.length) throw new Error("雲量予報の値なし");
      setSource(got);
      setFrameError("");
      setIndex(nearestIndex(got.times, Date.now()));
    } catch (e) {
      if (!gone()) setError(`雲量予報の取得に失敗: ${(e as Error).message}`);
    } finally {
      if (!gone()) setBusy(false);
    }
  };

  // はじめの読み取り（点で聞くときは、地図のパネルが表示範囲を知らせてから）。過去分を変えたら読み直す
  const ready = way === "points" ? box !== null : hasMap;
  useEffect(() => { if (ready) void load(); }, [ready, o.past]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wall) return;
    const t = setInterval(() => void load(), WALL_MS);
    return () => clearInterval(t);
  }, [wall, o.past]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { asked.current++; setViewLayer(owner, null); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 選んだ時刻を読む（スライダーを動かしている間は、止まってから）
  const n = source?.times.length ?? 0;
  const at = Math.max(0, Math.min(index, n - 1));
  const drawn = shown !== null && shown.source === source && shown.index === at;
  useEffect(() => {
    if (!source || drawn) return;
    let live = true;
    const show = (values: Uint8Array) => {
      if (!live) return;
      setFrameError("");
      setShown({ source, index: at, values });
    };
    const have = frames.peek(source, at);
    if (have) {
      show(have);
      return;
    }
    const stop = wait(playing || !shown ? 0 : SETTLE_MS, () => {
      frames.load(source, at).then(show, (e: Error) => { if (live) setFrameError(`この時刻の雲量の取得に失敗: ${e.message}`); });
    });
    return () => { live = false; stop(); };
  }, [source, at, drawn, again]); // eslint-disable-line react-hooks/exhaustive-deps

  // 次の時刻を先に読んでおく。再生は、出してから FRAME_MS で次へ（まだ読めていなければ、読めてから）
  useEffect(() => {
    if (!source || !drawn || n < 2) return;
    for (let k = 1; k <= (playing ? AHEAD : 1); k++) frames.load(source, (at + k) % n).catch(() => undefined);
    if (playing) return wait(FRAME_MS, () => setIndex((at + 1) % n));
  }, [source, at, drawn, playing, n]);
  // 再生中に読めない時刻は、少し待ってとばす
  useEffect(() => {
    if (playing && frameError && n > 1) return wait(SKIP_MS, () => { setFrameError(""); setIndex((at + 1) % n); });
  }, [playing, frameError, at, n]);

  // 地図: 1 時刻の格子を画像で重ねる（地図は寄せない）
  useEffect(() => {
    if (!shown) return;
    setViewLayer(owner, { title: "雲量マップ", raster: rasterOf(shown.source.grid, shown.values, o.style), fit: false, legend: legendItems(o.style) });
  }, [shown, o.style]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (i: number) => {
    setPlaying(false);
    setFrameError("");
    setAgain((x) => x + 1);
    if (n) setIndex(((i % n) + n) % n);
  };
  const whole = way !== "points";
  return (
    <div className="cloudMap flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <Note className="cloudSource">{sourceText(config, viaMikage, way)}</Note>
      {!hasMap && usable ? <Note className="cloudNoMap">ダッシュボードに地図のパネルを置くと、雲量を重ねる</Note> : null}
      {instead && source ? <Note className="cloudInstead">NOAA GFS に届かないため、{source.label} の予報を点で表示（{instead}）</Note> : null}
      {error || frameError ? <Notice tone="bad">{error || frameError}</Notice> : null}
      {source ? (
        <>
          <Bar className="cloudTime" data-index={at} data-count={n} data-at={source.times[at]} data-playing={playing ? "1" : "0"} data-drawn={drawn ? "1" : "0"}>
            <Button size="xs" variant="outline" className="cloudPrev" title="前の時刻" aria-label="前の時刻" onClick={() => go(at - 1)}><ChevronLeftIcon /></Button>
            <input type="range" className="cloudSlider min-w-24 flex-1 accent-primary" min={0} max={Math.max(0, n - 1)} step={1} value={at} aria-label="時刻"
              onChange={(e) => go(Number(e.target.value))} />
            <Button size="xs" variant="outline" className="cloudNext" title="次の時刻" aria-label="次の時刻" onClick={() => go(at + 1)}><ChevronRightIcon /></Button>
            <Button size="xs" variant={playing ? "secondary" : "outline"} className="cloudPlay" title={`時刻を進める（${FRAME_MS / 1000} 秒ごと）`}
              onClick={() => setPlaying(!playing)}>{playing ? <PauseIcon /> : <PlayIcon />}{playing ? "停止" : "再生"}</Button>
            <Button size="xs" variant="outline" className="cloudNow" title="今に最も近い予報の時刻" onClick={() => go(nearestIndex(source.times, Date.now()))}>今</Button>
          </Bar>
          <div className="flex items-center gap-1.5">
            <span className="cloudWhen font-medium">{frameText(source, at)}</span>
            {!drawn && !frameError ? <Spinner /> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="cloudLegend h-3 w-40 rounded-sm border" style={{ background: legendGradient(o.style) }} title={STYLE_LABELS[o.style]} />
            <Note>0〜100 %・{STYLE_LABELS[o.style]}</Note>
          </div>
          <Note className="cloudStatus">{statusText(source)}</Note>
          {source.box && movedAway(source.box, box) ? <Note className="cloudMoved">地図の範囲が変わった（「取得」で今の範囲を取り直す）</Note> : null}
        </>
      ) : busy ? <div className="m-auto"><Spinner /></div> : null}
      {usable ? (
        <Bar className="mt-auto">
          <Button size="xs" variant="ghost" className="cloudLoad" title={whole ? "いちばん新しい予報を読み直す" : "地図の表示範囲で雲量の予報を取り直す"} disabled={busy || !ready}
            onClick={() => void load()}>
            <RefreshCwIcon />{whole ? "最新を取得" : "取得"}
          </Button>
          {busy && source ? <Spinner /> : null}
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
          <Num value={o.past} max={PAST_DAYS} step="1" int label="過去分" onChange={(v) => set({ past: v })} />
          <Note>日前から</Note>
        </FieldRow>
      ) : null}
      <FieldRow label="再生">
        <Check checked={o.play} label="開いたら再生" onChange={(v) => set({ play: v })}>開いたら再生（大画面向け）</Check>
      </FieldRow>
    </div>
  );
}
