// 表示の部品「衛星パス」（MIKAGE の「衛星パス」ドックと同じ: 衛星の地上軌跡と、最小〜最大のオフナディア角で撮像可能な範囲）。
// 時点はその前後、期間はその時刻から。‹ › で時刻を送り、今の時刻に追従もできる。衛星はほかのパネルで選んだ衛星、なければ見え方の
// 種別・衛星名で絞ったもの（10 機まで）。地図はダッシュボードの地図のパネルに重ねる。計算はこのページで（src/orbit/track.ts）。見るだけ。
import { useEffect, useMemo, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, PauseIcon, PlayIcon, RefreshCwIcon } from "lucide-react";
import { Bar, Check, FieldRow, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { catalogLabels } from "../../orbit/load";
import { type SatelliteTrack, satelliteTrack, trackRows } from "../../orbit/track";
import { timeText } from "../../core/zone";
import { ClockBadge } from "../ClockBar";
import { followsClock } from "../clock-links";
import { clockMode, goLive, pageNow, pauseClock, playClock, setPageTime } from "../page-clock";
import { PASS_DAYS, PASS_WINDOWS, type PassOpts, passColor, passLayer, passOptsOf, passOptsValue, passSats, passSpan } from "../pass-views";
import { setViewLayer, viewSpec } from "../view-layers";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { Num, When } from "./common";
import { usePlanInputs } from "./plan-common";

/** 今の時刻に追従する間隔（MIKAGE のドックと同じ 30 秒）。 */
const FOLLOW_MS = 30_000;
/** 再生: 0.5 秒ごとに進める分。 */
const PLAY_MINUTES = 2;

export function SatPass({ p, targets, opts, wall }: ViewProps) {
  const owner = `sat_pass:${p.id}`;
  const o = passOptsOf(opts);
  const { inputs, loading, error: loadError, reload } = usePlanInputs(o.catalog);
  // 時刻: 追従している間は今、‹ › や時刻の欄で動かすと止まる
  const [fixed, setFixed] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [play, setPlaying] = useState(false);
  useEffect(() => { if (o.mode !== "at") setPlaying(false); }, [o.mode]);
  const [marked, setChosen] = useState<string | null>(null);
  // ページの時刻に連動（はじめのとおり）していれば、時刻の操作はページの時刻を動かす
  const linked = followsClock(p);
  const live = linked ? clockMode.value === "live" : fixed === null;
  const following = linked ? live : live && (o.follow || wall);
  const at = linked ? pageNow.value : fixed ?? now;
  useEffect(() => () => setViewLayer(owner, null), []); // eslint-disable-line react-hooks/exhaustive-deps
  // この部品だけの再生は時点の表示だけ（期間に変えたら止める）
  const playing = linked ? clockMode.value === "play" : play && o.mode === "at";
  useEffect(() => {
    if (!following || linked) return;
    const t = setInterval(() => setNow(Date.now()), FOLLOW_MS);
    return () => clearInterval(t);
  }, [following, linked]);
  useEffect(() => {
    if (!playing || linked) return;
    const t = setInterval(() => setFixed((x) => (x ?? Date.now()) + PLAY_MINUTES * 60_000), 500);
    return () => clearInterval(t);
  }, [playing, linked]);

  const picked = useMemo(() => targets.map((t) => t.id).filter(Boolean), [targets]);
  const chosenSats = useMemo(() => (inputs ? passSats(inputs.sats, picked, o) : null), [inputs, picked, o.kinds.join("\n"), o.satellites]); // eslint-disable-line react-hooks/exhaustive-deps
  const [start, end] = passSpan(o, at);
  const tracks = useMemo(() => {
    if (!chosenSats) return null;
    const out: SatelliteTrack[] = [];
    const failed: string[] = [];
    for (const s of chosenSats.sats) {
      const t = satelliteTrack(s, start, end, { maxOffNadir: o.maxOffNadir, minSun: o.minSun, at: o.mode === "at" ? at : null });
      if (t && t.track.length) out.push(t);
      else failed.push(s.name);
    }
    return { out, failed };
  }, [chosenSats, start, end, o.maxOffNadir, o.minSun, o.mode, at]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownAt = o.mode === "at" ? at : null;
  const rows = useMemo(() => (tracks ? trackRows(tracks.out, shownAt) : []), [tracks, shownAt]);
  // 選んだ衛星が一覧からなくなったら（ほかのパネルの選択・見え方の変更）選んでいないものとして見せる
  const chosen = rows.some((r) => r[0] === marked) ? marked : null;

  // 地図: 衛星ごとの色で軌跡・範囲・位置・時刻
  useEffect(() => {
    if (!tracks) return;
    if (!tracks.out.length) return setViewLayer(owner, null);
    const layer = passLayer(tracks.out, shownAt, o.ticks);
    const selected = chosen === null ? undefined : new Set(layer.rows.flatMap((r, i) => (r[2] === chosen ? [i] : [])));
    setViewLayer(owner, {
      title: "衛星パス", columns: layer.columns, rows: layer.rows, looks: layer.looks, selected,
      specs: [viewSpec("衛星パス", { color: "衛星", opacity: 0.9, icons: Object.fromEntries(Object.entries(layer.colors).map(([k, c]) => [k, { color: c }])) })],
    });
  }, [tracks, shownAt, o.ticks, chosen]); // eslint-disable-line react-hooks/exhaustive-deps

  const moveTo = (ms: number) => {
    if (linked) return setPageTime(ms);
    setPlaying(false);
    setFixed(ms);
  };
  const step = (sign: number) => moveTo(at + sign * (o.mode === "at" ? o.window : o.days * 1440) * 60_000);
  const toNow = () => {
    if (linked) return goLive();
    setPlaying(false);
    setFixed(null);
    setNow(Date.now());
  };
  const toggle = () => { if (!linked) setPlaying(!playing); else if (playing) pauseClock(); else playClock(); };
  return (
    <div className="satPass flex h-full min-h-0 flex-col gap-1.5 text-sm">
      {loadError ? <Notice tone="bad">衛星カタログの読み込みに失敗: {loadError}</Notice> : null}
      <Bar className="passTime" data-at={at} data-start={start} data-end={end} data-following={following ? "1" : "0"}>
        <Button size="xs" variant="outline" className="passPrev" title={o.mode === "at" ? `${o.window} 分前へ` : `${o.days} 日前へ`} aria-label="前へ" onClick={() => step(-1)}><ChevronLeftIcon /></Button>
        <When value={at} label="時刻" onChange={moveTo} />
        <Button size="xs" variant="outline" className="passNext" title={o.mode === "at" ? `${o.window} 分後へ` : `${o.days} 日後へ`} aria-label="次へ" onClick={() => step(1)}><ChevronRightIcon /></Button>
        <Button size="xs" variant={live ? "secondary" : "outline"} className="passNow" title={linked ? "ページの時刻を現在に戻す（実際の時刻に追従）" : "現在時刻に設定（追従する設定の場合は 30 秒ごとに更新）"}
          onClick={toNow}>今</Button>
        {o.mode === "at" ? (
          <Button size="xs" variant="ghost" className="passPlay" title={playing ? "停止" : linked ? "ページの時刻を進める" : `時刻を進める（0.5 秒で ${PLAY_MINUTES} 分）`} aria-label={playing ? "停止" : "再生"}
            onClick={toggle}>{playing ? <PauseIcon /> : <PlayIcon />}</Button>
        ) : null}
        <Note className="passSpan">{o.mode === "at" ? `${timeText(at).slice(0, 16)} 前後 ${o.window} 分` : `${timeText(start).slice(0, 16)}〜${timeText(end).slice(0, 16)}`}{following ? "（追従中）" : ""}</Note>
        {linked ? <ClockBadge /> : null}
        <Button size="xs" variant="ghost" className="ml-auto" title="衛星カタログの最新を取得" disabled={loading} onClick={reload}><RefreshCwIcon />最新を取得</Button>
      </Bar>
      {!inputs && !loadError ? <div className="m-auto"><Spinner /></div> : null}
      {chosenSats && !chosenSats.sats.length ? (
        <Note>{inputs?.sats.length ? (picked.length ? `選択した衛星（${picked.slice(0, 3).join("、")}）が衛星カタログになし` : "条件に合う衛星なし（「編集…」で種別・衛星を確認）") : "衛星なし"}</Note>
      ) : null}
      {chosenSats?.more ? <Note>衛星が多いため、先頭の {chosenSats.sats.length} 機のみ（他のパネルで衛星を選択するか、「編集…」で絞り込み）</Note> : null}
      {chosenSats?.unknown.length ? <Note>衛星カタログにない衛星: {chosenSats.unknown.slice(0, 5).join("、")}</Note> : null}
      {tracks?.failed.length ? <Note>軌道の計算に失敗した衛星: {tracks.failed.join("、")}</Note> : null}
      {rows.length ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Note className="passCount">{rows.length} 機の軌跡と撮像可能な範囲{picked.length ? "（選択した衛星）" : ""}</Note>
          <table className="passList mt-1 w-full text-xs [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
            <thead className="sticky top-0 bg-card text-muted-foreground">
              <tr className="text-left">
                <th className="px-1 font-normal">衛星</th><th className="px-1 font-normal">{o.mode === "at" ? "位置" : "開始時の位置"}</th>
                <th className="px-1 font-normal">高度</th><th className="px-1 font-normal">軌道</th><th className="px-1 font-normal">撮像可能な範囲</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r[0]} data-sat={r[0]} aria-selected={chosen === r[0]} title="押すと地図でこの衛星を選択"
                  className={`passRow cursor-pointer border-t hover:bg-muted/60 ${chosen === r[0] ? "bg-accent" : ""}`} onClick={() => setChosen(chosen === r[0] ? null : r[0])}>
                  <td className="px-1"><span className="mr-1 inline-block size-2 rounded-full" style={{ background: passColor(i) }} />{r[0]}</td>
                  <td className="px-1">{r[1]}</td><td className="px-1">{r[2]}</td><td className="px-1">{r[3]}</td><td className="px-1">{r[4]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

export function SatPassFields({ p, opts, setOpts }: ViewFieldsProps) {
  const o = passOptsOf(opts);
  const { inputs } = usePlanInputs(o.catalog);
  const set = (patch: Partial<PassOpts>) => setOpts(passOptsValue({ ...o, ...patch }));
  const kinds = inputs?.kinds.names ?? ["光学", "SAR", "IR"];
  const catalogs = catalogLabels();
  return (
    <div className="passOpts flex flex-col">
      {catalogs.length > 1 ? (
        <FieldRow label="衛星カタログ">
          <NativeSelect size="sm" value={String(o.catalog)} aria-label="衛星カタログ" onChange={(e) => set({ catalog: Number(e.target.value) })}>
            {catalogs.map((c, i) => <NativeSelectOption key={c} value={String(i)}>{c}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
      ) : null}
      <FieldRow label="表示">
        <NativeSelect size="sm" value={o.mode} aria-label="表示" onChange={(e) => set({ mode: e.target.value as PassOpts["mode"] })}>
          <NativeSelectOption value="at">時点</NativeSelectOption>
          <NativeSelectOption value="range">期間</NativeSelectOption>
        </NativeSelect>
        {o.mode === "at" ? (
          <NativeSelect size="sm" value={String(o.window)} aria-label="前後の時間" onChange={(e) => set({ window: Number(e.target.value) })}>
            {PASS_WINDOWS.map(([m, label]) => <NativeSelectOption key={m} value={String(m)}>前後 {label}</NativeSelectOption>)}
          </NativeSelect>
        ) : (
          <NativeSelect size="sm" value={String(o.days)} aria-label="期間の長さ" onChange={(e) => set({ days: Number(e.target.value) })}>
            {PASS_DAYS.map((d) => <NativeSelectOption key={d} value={String(d)}>{d} 日</NativeSelectOption>)}
          </NativeSelect>
        )}
      </FieldRow>
      <FieldRow label="種別" note="他のパネルで衛星が未選択の場合に適用。ここも未選択の場合はすべて（10 機まで）">
        {kinds.map((k) => (
          <Check key={k} checked={o.kinds.includes(k)} label={`種別 ${k}`} onChange={(v) => set({ kinds: v ? [...o.kinds, k] : o.kinds.filter((x) => x !== k) })}>{k}</Check>
        ))}
      </FieldRow>
      <FieldRow label="衛星" note="衛星名・シリーズ・別名（カンマ区切り。空欄はすべて）">
        <Input className="h-7 min-w-0 flex-1 text-xs" value={o.satellites} aria-label="衛星で絞り込み" placeholder="WorldView, ASNARO" onChange={(e) => set({ satellites: e.target.value })} />
      </FieldRow>
      <FieldRow label="オフナディア角">
        <Num value={o.maxOffNadir} max={80} step="1" label="オフナディア角の上限" placeholder="衛星の上限" onChange={(v) => set({ maxOffNadir: v })} onEmpty={() => set({ maxOffNadir: null })} />
        <Note>° 以下（空欄は衛星の上限）</Note>
      </FieldRow>
      <FieldRow label="日照条件">
        <NativeSelect size="sm" value={o.minSun === null ? "" : String(o.minSun)} aria-label="日照条件" onChange={(e) => set({ minSun: e.target.value === "" ? null : Number(e.target.value) })}>
          <NativeSelectOption value="">考慮なし</NativeSelectOption>
          <NativeSelectOption value="10">日中のみ撮像する衛星は日中に限定（太陽高度 10° 以上）</NativeSelectOption>
          <NativeSelectOption value="0">日中のみ撮像する衛星は日中に限定（太陽高度 0° 以上）</NativeSelectOption>
        </NativeSelect>
      </FieldRow>
      <FieldRow label="時刻">
        <Check checked={o.ticks} label="軌跡に時刻を表示" onChange={(v) => set({ ticks: v })}>軌跡に時刻を表示</Check>
        {followsClock(p) ? null : <Check checked={o.follow} label="現在時刻に追従" onChange={(v) => set({ follow: v })}>現在時刻に追従（30 秒ごと）</Check>}
      </FieldRow>
    </div>
  );
}
