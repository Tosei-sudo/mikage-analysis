// ページの時刻（page-clock.ts）の画面: 上の帯（出すかはダッシュボードの設定で）・選択の行に出す今の時刻・連動の印と、
// パネルのメニュー・編集の窓の「ページの時刻に連動」「選んだ行の日時へページの時刻を動かす」。
import { useEffect } from "react";
import { ChevronLeftIcon, ChevronRightIcon, ClockIcon, PauseIcon, PlayIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuCheckboxItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, FieldRow, Note } from "@/components/app";
import { dayText, timeText } from "../core/zone";
import { AUTO_COLUMN, choosesTime, clockValue, clockable, followsClock, ownTimes } from "./clock-links";
import { chooseTime, clockTargets, clockUsed, fromTitle } from "./clock-state";
import type { Panel } from "./model";
import { RANGE_DAYS, SPEEDS, clockMode, clockRange, goLive, pageNow, pauseClock, playClock, setPageTime, shiftClock, speed } from "./page-clock";
import * as st from "./state";
import { When } from "./views/common";

const DAY = 86_400_000;
/** スライダーの刻み。 */
const SLIDE_MS = 10 * 60_000;

/** 自分の一覧で選ぶ部品: 選んだ回の日時（ms。なしは null）と言葉。そう決めたパネルなら、ページの時刻が動く。 */
export function useChosenTime(p: Panel, at: number | null, label: string): void {
  useEffect(() => chooseTime(p.id, at, label), [at, p.clockFrom]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** 連動の印。 */
export const ClockBadge = () => (
  <Badge variant="outline" className="clockBadge h-5 gap-1 px-1.5 text-[11px] font-normal text-primary" title="ダッシュボードのページの時刻に連動（パネルの「…」メニューで外せる）"><ClockIcon className="size-3" />ページの時刻に連動</Badge>
);

/** パネルの題の行: ページの時刻が今でないとき、その時刻の答えだと分かるように（表示の部品は、中に自分で書く）。 */
export function ClockMark({ p }: { p: Panel }) {
  if (clockMode.value === "live" || p.kind === "view" || !clockTargets(p).some(followsClock)) return null;
  return <span className="clockMark inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-primary tabular-nums" title="ページの時刻に連動（その時刻の値）"><ClockIcon className="size-3" />{timeText(pageNow.value).slice(5)}</span>;
}

/** 選択の行: 帯を出していなくても、ページの時刻が今でないことが分かり、今に戻せるように。 */
export function ClockChip() {
  if (clockMode.value === "live" || st.layout.value.clockBar || !clockUsed.value) return null;
  const from = fromTitle();
  return (
    <Badge variant="secondary" className="clockChip gap-1 pr-0.5" title={from ? `ページの時刻: ${from}` : "ページの時刻"}>
      <ClockIcon className="size-3" />
      <span className="tabular-nums">{timeText(pageNow.value)}</span>
      <Button variant="ghost" size="icon-xs" className="size-4" aria-label="ページの時刻を今に戻す" title="今に戻す" onClick={goLive}><XIcon className="size-3" /></Button>
    </Badge>
  );
}

/** 上の帯。 */
export function ClockBar() {
  if (!st.layout.value.clockBar) return null;
  const mode = clockMode.value;
  const now = pageNow.value;
  const [lo, hi] = clockRange.value;
  const real = Date.now();
  const at = (ms: number) => `${(100 * (ms - lo)) / (hi - lo)}%`;
  const used = clockUsed.value;
  const live = mode === "live";
  const from = fromTitle();
  return (
    <div className="clockBar flex flex-wrap items-center gap-x-2 gap-y-1 border-b bg-muted/40 px-4 py-1 text-xs" role="group" aria-label="ページの時刻" data-mode={mode} data-at={now}>
      <span className="font-semibold text-muted-foreground">ページの時刻</span>
      <Button size="xs" variant={live ? "default" : "outline"} className="clockLive w-20" aria-pressed={live} title="実際の時刻に追従" onClick={goLive}>{live ? "今に追従中" : "今に戻る"}</Button>
      <Button size="icon-xs" variant="outline" className="clockPrev" aria-label="1 時間前へ" title="1 時間前へ" onClick={() => shiftClock(-60)}><ChevronLeftIcon /></Button>
      {/* 目盛り: 日の境目と、実際の今（つまみの半分の幅だけ内側に、スライダーと合わせる） */}
      <div className="relative h-8 min-w-48 flex-1">
        <div aria-hidden className="pointer-events-none absolute inset-x-2 inset-y-0">
          {Array.from({ length: RANGE_DAYS }, (_x, i) => lo + i * DAY).map((d) => (
            <span key={d} className="absolute top-1 h-3.5 border-l border-muted-foreground/40" style={{ left: at(d) }}>
              <span className="absolute top-3.5 left-0 text-[10px] leading-3 whitespace-nowrap text-muted-foreground tabular-nums">{dayText(d).slice(5).replace("-", "/")}</span>
            </span>
          ))}
          {!live && real >= lo && real <= hi ? <span className="clockReal absolute top-0.5 h-4 border-l-2 border-destructive" style={{ left: at(real) }} title="今" /> : null}
        </div>
        <input type="range" className="clockSlider absolute inset-x-0 top-0.5 h-4 w-full cursor-pointer accent-primary" min={lo} max={hi} step={SLIDE_MS} value={now} aria-label="ページの時刻" aria-valuetext={timeText(now)}
          onChange={(e) => setPageTime(Number(e.target.value))} />
      </div>
      <Button size="icon-xs" variant="outline" className="clockNext" aria-label="1 時間後へ" title="1 時間後へ" onClick={() => shiftClock(60)}><ChevronRightIcon /></Button>
      <When value={now} label="ページの時刻の日時" onChange={(ms) => setPageTime(ms)} />
      <Button size="xs" variant={mode === "play" ? "default" : "outline"} className="clockPlay w-16" onClick={mode === "play" ? pauseClock : playClock}>{mode === "play" ? <PauseIcon /> : <PlayIcon />}{mode === "play" ? "停止" : "再生"}</Button>
      <NativeSelect size="sm" className="clockSpeed h-7 text-xs" value={String(speed.value)} aria-label="再生の速さ" onChange={(e) => { speed.value = Number(e.target.value); }}>
        {SPEEDS.map(([k, label]) => <NativeSelectOption key={k} value={String(k)}>{label}</NativeSelectOption>)}
      </NativeSelect>
      <Note className={cn("clockWhy w-56 overflow-hidden text-ellipsis whitespace-nowrap")} title={from || undefined}>{from || (used ? "" : "連動しているパネルなし（パネルの「…」で付ける）")}</Note>
    </div>
  );
}

/** パネルのメニュー: 連動の付け外し（地図は、重ねたレイヤーもまとめて）と、選んだ行で時刻を動かすか。 */
export function ClockItems({ p }: { p: Panel }) {
  const list = clockTargets(p);
  // 時刻に連動したパネルがなければ、動かしても何も変わらない
  const chooses = Boolean(p.clockFrom) || (clockUsed.value && choosesTime(p) && (ownTimes(p) || Boolean(st.timeColumnOf(p.data))));
  if (!list.length && !chooses) return null;
  const on = list.length > 0 && list.every(followsClock);
  return (
    <>
      <DropdownMenuSeparator />
      {list.length ? <DropdownMenuCheckboxItem checked={on} onCheckedChange={(v) => { for (const x of list) st.setClock(x.id, Boolean(v)); }}>ページの時刻に連動</DropdownMenuCheckboxItem> : null}
      {chooses ? <DropdownMenuCheckboxItem checked={Boolean(p.clockFrom)} onCheckedChange={(v) => st.setClockFrom(p.id, v ? AUTO_COLUMN : "")}>選んだ行の日時へページの時刻を動かす</DropdownMenuCheckboxItem> : null}
    </>
  );
}

/** 編集の窓の欄（地図のレイヤーは、レイヤーの欄で 1 つずつ）。 */
export function ClockFields({ p, set }: { p: Panel; set: (patch: Partial<Panel>) => void }) {
  const can = clockable(p);
  const own = ownTimes(p);
  const dates = p.kind === "view" ? [] : Object.entries(st.dataKinds(p.data)).filter(([, k]) => k === "date").map(([c]) => c);
  const chooses = choosesTime(p) && (own || Boolean(p.clockFrom) || dates.length > 0);
  if (!can && !chooses) return null;
  const auto = p.data ? st.timeColumnOf(p.data) : "";
  return (
    <FieldRow label="ページの時刻" note={can ? "連動すると、NOW()・衛星の位置・雲量などの「今」がページの時刻に（外すと実際の時刻）" : "ページの時刻に連動したパネル（雲量マップ・衛星パスなど）が、選んだ行の日時のものに"}>
      {can ? <ClockCheck p={p} onChange={(clock) => set({ clock })} /> : null}
      {chooses && own ? <Check checked={Boolean(p.clockFrom)} label="選んだ回の日時へページの時刻を動かす" onChange={(v) => set({ clockFrom: v ? AUTO_COLUMN : undefined })}>選んだ回の日時へページの時刻を動かす</Check> : null}
      {chooses && !own ? (
        <NativeSelect size="sm" value={p.clockFrom ?? ""} aria-label="行を選んだとき" onChange={(e) => set({ clockFrom: e.target.value || undefined })}>
          <NativeSelectOption value="">行を選んでも動かさない</NativeSelectOption>
          <NativeSelectOption value={AUTO_COLUMN}>選んだ行の日時へ動かす{auto ? `（${auto}）` : ""}</NativeSelectOption>
          {[...new Set([...dates, ...(p.clockFrom && p.clockFrom !== AUTO_COLUMN ? [p.clockFrom] : [])])].map((c) => <NativeSelectOption key={c} value={c}>選んだ行の「{c}」へ動かす</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
    </FieldRow>
  );
}

/** 連動のチェック（パネル・レイヤー）。 */
export const ClockCheck = ({ p, onChange }: { p: Pick<Panel, "kind" | "text" | "view" | "clock">; onChange: (clock: boolean | undefined) => void }) => (
  <Check checked={followsClock(p)} label="ページの時刻に連動" onChange={(v) => onChange(clockValue(p, v))}>ページの時刻に連動</Check>
);
