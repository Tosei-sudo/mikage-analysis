// ページの時刻: ダッシュボードの中で共通の「今」。連動したパネル（雲量マップ・衛星パス・衛星の位置の SQL など）とデータが、この時刻で動く。
// - 今に追従: 実際の時刻どおり（開いたとき）
// - 選んだ時刻: 時刻の帯・雲量マップのスライダー、または選んだ行の日時（そう決めたパネルだけ）
// - 再生: 選んだ速さで先へ進める。読むのが間に合わない部品があれば待つ
// ページを開いている間だけのもので、保存しない。どのパネルが連動するかは clock-links.ts。DOM なし（単体テストが読む）。
import { computed, effect, signal } from "@preact/signals-react";
import { msAt, partsOf } from "../core/zone";

const MINUTE = 60_000;
const DAY = 86_400_000;
/** 今に追従している間、時刻を進める間隔。 */
export const LIVE_MS = 30_000;
/** 再生で時刻を進める間隔。 */
export const STEP_MS = 500;
/** 再生で、読んでいる部品を待つ長さ（過ぎたら先へ進む）。 */
const HOLD_MS = 8_000;
/** 時刻の帯に出す日数。 */
export const RANGE_DAYS = 7;
/** 再生の速さ（1 秒で進む分）。 */
export const SPEEDS: [number, string][] = [[1, "1 秒で 1 分"], [10, "1 秒で 10 分"], [30, "1 秒で 30 分"], [60, "1 秒で 1 時間"], [180, "1 秒で 3 時間"]];

export type ClockMode = "live" | "at" | "play";
/** 時刻を動かした行のあるパネルと、その言葉。 */
export interface ClockFrom {
  panel: string;
  label: string;
}
export interface PageClock {
  mode: ClockMode;
  /** 選んだ時刻・再生の今（ms。今に追従の間は使わない）。 */
  at: number;
  /** 再生を始めた時刻（帯の終わりまで進んだら、ここに戻る。null は今から）。 */
  origin: number | null;
  from: ClockFrom | null;
}

const LIVE: PageClock = { mode: "live", at: 0, origin: null, from: null };
export const pageClock = signal<PageClock>(LIVE);
export const speed = signal(10);
/** 時刻を進めるか（連動したパネルのあるダッシュボードを見ている間。state.ts が決める）。 */
export const ticking = signal(false);
/** 実際の時刻（LIVE_MS ごと）。 */
const real = signal(Date.now());

export const clockMode = computed<ClockMode>(() => pageClock.value.mode);
/** ページの時刻（ms）。 */
export const pageNow = computed(() => (pageClock.value.mode === "live" ? real.value : pageClock.value.at));
/** 連動した計算の「今」（今に追従の間は null: 計算したときの実際の時刻）。 */
export const clockAt = (): number | null => (pageClock.peek().mode === "live" ? null : pageClock.peek().at);

/** その時刻の日の 0 時（時刻の表示の時刻で）。 */
export function dayStart(ms: number): number {
  const p = partsOf(ms);
  return msAt(p.year, p.month, p.day);
}

/** 時刻の帯の始まり（null は今日の 0 時）。今日からの帯に入らない時刻を選んだときだけ動かす。 */
const start = signal<number | null>(null);
export const clockRange = computed<[number, number]>(() => {
  const from = start.value ?? dayStart(real.value);
  return [from, from + RANGE_DAYS * DAY];
});

/** 時刻 at が入るように帯を動かす（入っていればそのまま）。 */
function fit(at: number): void {
  const today = dayStart(real.peek());
  if (at >= today && at <= today + RANGE_DAYS * DAY) start.value = null;
  else if (start.peek() === null || at < clockRange.peek()[0] || at > clockRange.peek()[1]) start.value = dayStart(at) - DAY;
}

/** ページの時刻を at にする（from は、選んだ行で動かしたとき）。 */
export function setPageTime(at: number, from: ClockFrom | null = null): void {
  if (!Number.isFinite(at)) return;
  fit(at);
  pageClock.value = { mode: "at", at, origin: null, from };
}

/** 今に追従する（今に戻る・開いたとき）。 */
export function goLive(): void {
  real.value = Date.now();
  start.value = null;
  if (pageClock.peek().mode !== "live") pageClock.value = LIVE;
}

/** パネルの選択を外した: そのパネルの行で動かした時刻なら、今に戻る。 */
export function releaseClock(panel: string): void {
  if (pageClock.peek().from?.panel === panel) goLive();
}

export function playClock(): void {
  const c = pageClock.peek();
  if (c.mode === "live") real.value = Date.now();
  pageClock.value = c.mode === "live" ? { mode: "play", at: real.peek(), origin: null, from: null } : { ...c, mode: "play", origin: c.at };
}

export function pauseClock(): void {
  const c = pageClock.peek();
  if (c.mode === "play") pageClock.value = { ...c, mode: "at", origin: null };
}

/** 前後に動かす（分）。 */
export const shiftClock = (minutes: number): void => setPageTime(pageNow.peek() + minutes * MINUTE);

/** 読んでいる部品（名前 → 待ち始めた時刻）。 */
const holds = new Map<string, number>();
/** 部品が、今の時刻のものを読んでいる（on）・読み終えた。再生は読み終えるまで待つ。 */
export function holdClock(who: string, on: boolean): void {
  if (!on) holds.delete(who);
  else if (!holds.has(who)) holds.set(who, Date.now());
}

/** 再生を 1 つ進める。 */
export function advance(now = Date.now()): void {
  const c = pageClock.peek();
  if (c.mode !== "play") return;
  for (const since of holds.values()) if (now - since < HOLD_MS) return;
  const next = c.at + (speed.peek() * MINUTE * STEP_MS) / 1000;
  // 帯の終わりまで進んだら、始めた時刻から繰り返す
  pageClock.value = { ...c, at: next > clockRange.peek()[1] ? c.origin ?? now : next };
}

const hidden = () => typeof document !== "undefined" && document.hidden;
effect(() => {
  if (!ticking.value) return;
  const mode = clockMode.value;
  if (mode === "at") return;
  if (mode === "live") real.value = Date.now();
  const beat = () => {
    if (hidden()) return;
    if (mode === "play") advance();
    else real.value = Date.now();
  };
  const timer = setInterval(beat, mode === "play" ? STEP_MS : LIVE_MS);
  // 裏にあった画面に戻ったら、すぐ今に合わせる
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", beat);
  return () => {
    clearInterval(timer);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", beat);
  };
});
