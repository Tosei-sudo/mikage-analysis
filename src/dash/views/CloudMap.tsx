// 表示の部品「雲量マップ」（MIKAGE の「雲量マップ」ドックと同じ色・時刻の送り方: スライダー・前後・再生・今）。
// 予報の元の格子を 1 時刻ずつ全体で読み（cloud-source.ts）、1 枚の画像としてダッシュボードの地図・3D マップのパネルに重ねる。
// 地図を動かしても取り直さない。予報は、組織の予報ファイル（MIKAGE が読む。表示の窓口 mikage/view/cloud_map。MIKAGE から開いた
// ときだけ）か NOAA の GFS（ページが直接読む）。点でしか聞けない予報サービスは、地図の表示範囲を最大 20 × 20 点で。見るだけ。
// 時刻は、ページの時刻に連動（はじめのとおり。前後の予報から内挿して、時刻どおりに動く）か、この部品だけの時刻（予報の時刻を 1 つずつ）。
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { returned } from "../../core/link";
import { mikage } from "../../core/mikage";
import { FRAME_MS, type CloudStyle, STYLE_LABELS, nearestIndex } from "../../orbit/cloud-grid";
import { askGfs } from "../../orbit/gfs";
import { FORECAST_DAYS, PAST_DAYS } from "../../orbit/weather";
import { askJson, cloudConfig, cloudFrames as frames } from "../cloud-setup";
import { followsClock } from "../clock-links";
import { fileSource, gfsPast, gfsSource, pointSource } from "../cloud-source";
import {
  type CloudOpts, type CloudSource, around, aroundText, between, cloudOptsOf, cloudOptsValue, frameText, legendGradient, legendItems, movedAway, rasterOf, sourceText,
  spanText, statusText, wayOf,
} from "../cloud-views";
import { MAPS } from "../model";
import { clockMode, goLive, holdClock, pageNow, pauseClock, playClock, setPageTime, speed } from "../page-clock";
import * as st from "../state";
import { mapExtent, setViewLayer } from "../view-layers";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { ClockBadge } from "../ClockBar";
import { timeText } from "../../core/zone";
import { Num } from "./common";

/** 大画面とページの時刻に連動しているときに、取り直す間隔（予報は 1 時間ごと）。 */
const WALL_MS = 60 * 60_000;
/** スライダーが止まってから読むまで（ms）。 */
const SETTLE_MS = 150;
/** 再生で先に読んでおく時刻の数と、読めない時刻をとばすまで（ms）。 */
const AHEAD = 3;
const SKIP_MS = 5_000;
/** 「開いたときに再生」の、ページの時刻の速さ（1 秒で進む分）。 */
const OPEN_SPEED = 60;
/** 連動しているときのスライダーの刻み。 */
const SLIDE_MS = 10 * 60_000;
const DAY = 86_400_000;

/** 地図に出す格子: 予報の時刻 a と b の間（b へ f だけ進んだところ。a と b が同じなら、その予報のまま）。 */
interface Pick {
  source: CloudSource;
  a: number;
  b: number;
  f: number;
}
const samePick = (x: Pick | null, y: Pick | null) => Boolean(x && y && x.source === y.source && x.a === y.a && x.b === y.b);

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
  const [shown, setShown] = useState<(Pick & { values: Uint8Array }) | null>(null);
  // ページの時刻に連動（しなければ、この部品だけの時刻）
  const linked = followsClock(p);
  const now = linked ? pageNow.value : 0;
  const live = linked && clockMode.value === "live";
  const [ownPlay, setPlaying] = useState(o.play);
  const playing = linked ? clockMode.value === "play" : ownPlay;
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
    if (!wall && !linked) return;
    const t = setInterval(() => void load(), WALL_MS);
    return () => clearInterval(t);
  }, [wall, linked, o.past]); // eslint-disable-line react-hooks/exhaustive-deps
  // MIKAGE につなぎ直した: 読めなかったものだけを読み直す（選んだ時刻はそのまま）
  const back = returned.value;
  useEffect(() => {
    if (error) void load();
    else if (frameError) setAgain((x) => x + 1);
  }, [back]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { asked.current++; setViewLayer(owner, null); holdClock(owner, false); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 選んだ時刻を読む（スライダーを動かしている間は、止まってから）
  const n = source?.times.length ?? 0;
  // 連動: 予報より前の日は、置き場に残っている NOAA の前の回から
  const before = linked && way === "gfs" && source !== null && now < source.times[0] ? Math.floor(now / DAY) : null;
  const past = useMemo(() => (before === null ? null : gfsPast(askGfs, before * DAY)), [before]);
  const from = past ?? source;
  const pair = linked && from ? around(from.times, now) : null;
  const own = Math.max(0, Math.min(index, n - 1));
  const pick: Pick | null = !from ? null : !linked ? { source: from, a: own, b: own, f: 0 } : pair && { source: from, ...pair };
  const at = pick?.a ?? 0;
  const drawn = samePick(shown, pick);
  const f = pick?.f ?? 0;
  useEffect(() => {
    if (!source) return;
    if (!pick) {
      // 連動: 予報の外の時刻では何も出さない
      setFrameError("");
      setShown(null);
      return holdClock(owner, false);
    }
    if (drawn && shown?.f === f) return;
    let on = true;
    const show = ([a, b]: Uint8Array[]) => {
      if (!on) return;
      setFrameError("");
      setShown({ ...pick, values: between(a, b, pick.f) });
      holdClock(owner, false);
    };
    const have = [frames.peek(pick.source, pick.a), frames.peek(pick.source, pick.b)];
    if (have[0] && have[1]) return show(have as Uint8Array[]);
    if (linked) holdClock(owner, true);
    const stop = wait(playing || !shown ? 0 : SETTLE_MS, () => {
      Promise.all([frames.load(pick.source, pick.a), frames.load(pick.source, pick.b)]).then(show, (e: Error) => {
        if (!on) return;
        setFrameError(`この時刻の雲量の取得に失敗: ${e.message}`);
        // 連動: ほかのパネルの時刻と違う雲を残さない
        if (linked) setShown(null);
        holdClock(owner, false);
      });
    });
    return () => { on = false; stop(); };
  }, [source, pick?.source, at, pick?.b, f, drawn, again, linked]); // eslint-disable-line react-hooks/exhaustive-deps

  // 次の時刻を先に読んでおく。この部品だけの再生は、出してから FRAME_MS で次へ（まだ読めていなければ、読めてから）
  const size = from?.times.length ?? 0;
  useEffect(() => {
    if (!pick || !drawn || size < 2) return;
    for (let k = 1; k <= (playing ? AHEAD : 1); k++) if (!linked || pick.b + k < size) frames.load(pick.source, (pick.b + k) % size).catch(() => undefined);
    if (playing && !linked) return wait(FRAME_MS, () => setIndex((at + 1) % n));
  }, [pick?.source, at, pick?.b, drawn, playing, linked, n, size]); // eslint-disable-line react-hooks/exhaustive-deps
  // 再生中に読めない時刻は、少し待ってとばす
  useEffect(() => {
    if (playing && !linked && frameError && n > 1) return wait(SKIP_MS, () => { setFrameError(""); setIndex((at + 1) % n); });
  }, [playing, linked, frameError, at, n]);
  // 「開いたときに再生」: はじめの雲を出したら、ページの時刻を進める（1 度だけ）
  const started = useRef(false);
  useEffect(() => {
    if (!linked || !o.play || !drawn || started.current) return;
    started.current = true;
    if (clockMode.peek() !== "live") return;
    speed.value = OPEN_SPEED;
    playClock();
  }, [linked, o.play, drawn]);

  // 地図: 1 時刻の格子を画像で重ねる（地図は寄せない）
  const none = linked && source !== null && !pick;
  useEffect(() => {
    if (!shown) {
      if (linked) setViewLayer(owner, null);
      return;
    }
    setViewLayer(owner, { title: "雲量マップ", raster: rasterOf(shown.source.grid, shown.values, o.style), fit: false, legend: legendItems(o.style) });
  }, [shown, o.style]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (i: number) => {
    setPlaying(false);
    setFrameError("");
    setAgain((x) => x + 1);
    if (n) setIndex(((i % n) + n) % n);
  };
  // 連動: 前後・スライダー・再生・今は、ページの時刻を動かす
  const times = source?.times ?? [];
  const step = (sign: 1 | -1) => {
    if (!linked) return go(at + sign);
    setAgain((x) => x + 1);
    const t = sign > 0 ? (from?.times ?? []).find((x) => x > now) : (from?.times ?? []).findLast((x) => x < now);
    setPageTime(t ?? now + sign * 3600_000);
  };
  const slider = linked
    ? { min: times[0] ?? 0, max: times[n - 1] ?? 0, step: SLIDE_MS, value: now, change: (v: number) => setPageTime(v) }
    : { min: 0, max: Math.max(0, n - 1), step: 1, value: at, change: go };
  const toggle = () => { if (!linked) setPlaying(!playing); else if (playing) pauseClock(); else playClock(); };
  const toNow = () => { if (linked) goLive(); else if (source) go(nearestIndex(source.times, Date.now())); };
  const whole = way !== "points";
  return (
    <div className="cloudMap flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <Note className="cloudSource">{sourceText(config, viaMikage, way)}</Note>
      {!hasMap && usable ? <Note className="cloudNoMap">ダッシュボードに地図のパネルを配置すると、雲量を重ねて表示</Note> : null}
      {instead && source ? <Note className="cloudInstead">NOAA GFS に接続できないため、{source.label} の予報を点で表示（{instead}）</Note> : null}
      {error || frameError ? <Notice tone="bad">{error || frameError}</Notice> : null}
      {source ? (
        <>
          <Bar className="cloudTime" data-index={at} data-count={n} data-at={linked ? now : source.times[at]} data-linked={linked ? "1" : "0"} data-playing={playing ? "1" : "0"} data-drawn={drawn ? "1" : "0"}>
            <Button size="xs" variant="outline" className="cloudPrev" title="前の時刻" aria-label="前の時刻" onClick={() => step(-1)}><ChevronLeftIcon /></Button>
            <input type="range" className="cloudSlider min-w-24 flex-1 accent-primary" min={slider.min} max={slider.max} step={slider.step} value={slider.value} aria-label="時刻"
              onChange={(e) => slider.change(Number(e.target.value))} />
            <Button size="xs" variant="outline" className="cloudNext" title="次の時刻" aria-label="次の時刻" onClick={() => step(1)}><ChevronRightIcon /></Button>
            <Button size="xs" variant={playing ? "secondary" : "outline"} className="cloudPlay" title={linked ? "ページの時刻を進める" : `時刻を進める（${FRAME_MS / 1000} 秒ごと）`}
              onClick={toggle}>{playing ? <PauseIcon /> : <PlayIcon />}{playing ? "停止" : "再生"}</Button>
            <Button size="xs" variant={live ? "secondary" : "outline"} className="cloudNow" title={linked ? "ページの時刻を現在に戻す（実際の時刻に追従）" : "現在に最も近い予報の時刻"} onClick={toNow}>今</Button>
          </Bar>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="cloudWhen font-medium">{linked ? timeText(now) : frameText(source, at)}</span>
            {linked ? <ClockBadge /> : null}
            {none ? <span className="cloudNone text-muted-foreground">予報なし（{spanText(times)} の予報あり）</span> : !drawn && !frameError ? <Spinner /> : null}
            {linked && pick ? <Note className="cloudFrom">{aroundText(pick.source, pick)}</Note> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="cloudLegend h-3 w-40 rounded-sm border" style={{ background: legendGradient(o.style) }} title={STYLE_LABELS[o.style]} />
            <Note>0〜100 %・{STYLE_LABELS[o.style]}</Note>
          </div>
          <Note className="cloudStatus">{statusText(source)}</Note>
          {source.box && movedAway(source.box, box) ? <Note className="cloudMoved">地図の範囲に変更あり（「取得」で現在の範囲を再取得）</Note> : null}
        </>
      ) : busy ? <div className="m-auto"><Spinner /></div> : null}
      {usable ? (
        <Bar className="mt-auto">
          <Button size="xs" variant="ghost" className="cloudLoad" title={whole ? "最新の予報を取得" : "地図の表示範囲で雲量の予報を再取得"} disabled={busy || !ready}
            onClick={() => void load()}>
            <RefreshCwIcon />{whole ? "最新を取得" : "取得"}
          </Button>
          {busy && source ? <Spinner /> : null}
        </Bar>
      ) : null}
    </div>
  );
}

export function CloudMapFields({ p, opts, setOpts }: ViewFieldsProps) {
  const linked = followsClock(p);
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
        <FieldRow label="過去分" note={`サービスへの問い合わせに含める、今日より前の日数（予報は ${FORECAST_DAYS} 日先まで）`}>
          <Num value={o.past} max={PAST_DAYS} step="1" int label="過去分" onChange={(v) => set({ past: v })} />
          <Note>日前から</Note>
        </FieldRow>
      ) : null}
      <FieldRow label="再生" note={linked ? "ページの時刻を 1 秒で 1 時間ずつ進める（連動している他のパネルにも反映）" : undefined}>
        <Check checked={o.play} label="開いたときに再生" onChange={(v) => set({ play: v })}>開いたときに再生（大画面向け）</Check>
      </FieldRow>
    </div>
  );
}
