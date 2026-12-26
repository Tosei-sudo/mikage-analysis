// 表示の部品「時計」の画面: アナログ（文字盤）・デジタル（並べる・一覧）と、編集の欄。決め方と計算は ../clock.ts。
// 1 秒ごと（秒を出さなければ分が変わったとき）に、この部品だけを描き直す。ページが裏にある間は止め、戻ったらすぐ合わせる。
// 書き出しの絵（board-export.ts）は svg の中の CSS の変数を解かないので、svg の色は currentColor と決まった色だけ。
import { memo, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, MoonIcon, PlusIcon, SunIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, Note } from "@/components/app";
import { scaleOf } from "../../core/look";
import { followsClock } from "../clock-links";
import { clockMode, pageNow } from "../page-clock";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import {
  CLOCK_ARRANGES, CLOCK_FACES, type ClockArrange, type ClockFace, type ClockItem, type ClockOpts, LINE, MAX_CLOCKS, WORLD_CLOCKS, type Wall, type Widths, type ZoneChoice,
  allZones, choiceOf, chosen, clockName, clockOpts, dateText, diffText, fitDigits, fitFaces, halfText, handAngles, isNight, minuteText, offsetText, savedClockOpts,
  searchZones, secondText, wallOf,
} from "../clock";
import { Choose, Row } from "./common";

/** 今の時刻（step ミリ秒の刻み）。PC のスリープや時計合わせのあともずれたままにならないよう、長くても 5 秒ごとに見る。 */
function useNow(step: number): number {
  const read = () => Math.floor(Date.now() / step) * step;
  const [now, setNow] = useState(read);
  useEffect(() => {
    let timer = 0;
    const go = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      setNow(read());
      timer = window.setTimeout(go, Math.min(step - (Date.now() % step) + 5, 5000));
    };
    go();
    document.addEventListener("visibilitychange", go);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", go);
    };
  }, [step]);
  return Math.floor(now / step) * step;
}

/** 時計 1 つの、今出す言葉。 */
interface Shown {
  key: string;
  name: string;
  /** 時間帯の説明（ポインターを乗せたとき）。 */
  title: string;
  wall: Wall | null;
  half: string;
  minute: string;
  second: string;
  date: string;
  diff: string;
  night: boolean;
}

function shownOf(o: ClockOpts, names: { name: string; place: string }[], now: number): Shown[] {
  const base = wallOf(o.clocks[0].zone, now);
  return o.clocks.map((c, i) => {
    const wall = wallOf(c.zone, now);
    const { name, place } = names[i];
    if (!wall) return { key: `${i}`, name, title: c.zone, wall, half: "", minute: "--:--", second: "", date: "", diff: "時間帯が不明", night: false };
    return {
      key: `${i}`, name, title: [name, place, offsetText(wall.offset)].filter((x, k, l) => x && l.indexOf(x) === k).join("・"), wall,
      half: halfText(wall, o.h12), minute: minuteText(wall, o.h12), second: o.sec ? secondText(wall) : "",
      date: o.date ? dateText(wall) : "", diff: o.diff && i && base ? diffText(wall, base) : "", night: isNight(wall),
    };
  });
}

export function ClockView({ p, opts }: ViewProps) {
  const o = useMemo(() => clockOpts(opts), [opts]);
  const names = useMemo(() => o.clocks.map((c) => ({ name: clockName(c), place: choiceOf(c).place })), [o]);
  // ページの時刻に連動していれば、選んだ時刻・再生の間はその時刻
  const real = useNow(o.sec ? 1000 : 60_000);
  const now = followsClock(p) && clockMode.value !== "live" ? pageNow.value : real;
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    if (!box) return;
    // 自分のスクロールバーで変わらない外側の大きさで測る
    const read = () => setSize((s) => (s[0] === box.offsetWidth && s[1] === box.offsetHeight ? s : [box.offsetWidth, box.offsetHeight]));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  const list = shownOf(o, names, now);
  // 並びは時刻が進んでも動かさない: 日付はいちばん長い形、時差は前日・翌日が付いた形の幅で
  const diffs = list.map((x) => (x.wall && x.diff && x.diff !== "時差なし" ? `${x.diff.replace(/・..$/, "")}・前日` : x.diff));
  const text = useWidths(box, o, list.map((x) => x.name), diffs);
  const [w, h] = size;
  return (
    <div ref={setBox} className="clockView relative h-full w-full overflow-auto" data-face={o.face} data-count={list.length}>
      {w > 0 && h > 0 && text ? (o.face === "digital" ? <Digits o={o} list={list} w={w} h={h} text={text} /> : <Faces o={o} list={list} w={w} h={h} text={text} />) : null}
    </div>
  );
}

/** 文字の幅を、この PC のフォントで測る（文字の大きさを 1 として。端の丸めの分を 1% 足す）。言葉が変わったときだけ。 */
function useWidths(box: HTMLElement | null, o: ClockOpts, names: string[], diffs: string[]): Widths | null {
  const [em, setEm] = useState<Widths | null>(null);
  const key = JSON.stringify([o.face, o.sec, o.date, o.h12, names, diffs]);
  useLayoutEffect(() => {
    if (!box) return;
    const ruler = document.createElement("div");
    ruler.style.cssText = "position:absolute;visibility:hidden;white-space:pre;font-size:100px;font-variant-numeric:tabular-nums";
    box.append(ruler);
    const k = scaleOf(box);
    const width = (text: string, weight: number): number => {
      const s = document.createElement("span");
      s.textContent = text;
      s.style.fontWeight = String(weight);
      ruler.append(s);
      return (s.getBoundingClientRect().width / k / 100) * 1.01;
    };
    const longest = (list: string[], weight: number) => Math.max(0, ...list.map((x) => (x ? width(x, weight) : 0)));
    // デジタルの時刻は Time の形（午前・午後は 0.4、秒は 0.5 の大きさ）、アナログの下の時刻はそのままの大きさ
    const time = o.face === "digital"
      ? width("00:00", 600) + (o.h12 ? 0.12 + 0.4 * width("午前", 500) : 0) + (o.sec ? 0.1 + 0.5 * width("00", 500) : 0)
      : width(`${o.h12 ? "午前 " : ""}00:00`, 500);
    setEm({ name: longest(names, 600), time, date: o.date ? width("12/22（火）", 400) : 0, diff: longest(diffs, 400) });
    ruler.remove();
  }, [box, key]);
  return em;
}

const spoken = (x: Shown) => `${x.name} ${x.half}${x.half ? " " : ""}${x.minute}`;

/** 日付と時差（入らなければ 2 行に折り返す）。 */
function Sub({ x, size, className }: { x: Shown; size: number; className?: string }) {
  if (!x.date && !x.diff) return null;
  return (
    <div className={cn("flex max-w-full flex-wrap gap-x-[1em] whitespace-nowrap text-muted-foreground tabular-nums", className)} style={{ fontSize: size, lineHeight: LINE }}>
      {x.date ? <span className="clockDate">{x.date}</span> : null}
      {x.diff ? <span className="clockDiff">{x.diff}</span> : null}
    </div>
  );
}

// ---- アナログ ----------------------------------------------------------------------------------------

type FitProps = { o: ClockOpts; list: Shown[]; w: number; h: number; text: Widths };

function Faces({ o, list, w, h, text }: FitProps) {
  const fit = useMemo(() => fitFaces(list.length, w, h, text), [list.length, w, h, text]);
  return (
    <div className="grid min-h-full content-evenly items-start gap-3" style={{ gridTemplateColumns: `repeat(${fit.cols}, minmax(0, 1fr))` }}>
      {list.map((x) => (
        <div key={x.key} className="clockItem flex min-w-0 flex-col items-center" data-night={x.night} title={x.title}>
          <Face x={x} size={fit.face} tone={o.night ? (x.night ? "night" : "day") : "plain"} />
          <div className={cn("mt-1.5 flex max-w-full font-semibold", fit.stack ? "flex-col items-center" : "items-baseline gap-[0.4em]")} style={{ fontSize: fit.font, lineHeight: LINE }}>
            <span className="clockName max-w-full min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{x.name}</span>
            <span className="clockTime shrink-0 font-medium whitespace-nowrap tabular-nums">{x.half ? `${x.half} ` : ""}{x.minute}</span>
          </div>
          {fit.subs ? <Sub x={x} size={fit.sub} className="justify-center" /> : null}
        </div>
      ))}
    </div>
  );
}

const TONES = {
  day: "border-input bg-white text-[#1d2433] dark:bg-[#dfe4ec]",
  night: "border-[#27324a] bg-[#27324a] text-[#eef1f7] dark:border-border dark:bg-[#1c1c1c]",
  plain: "border-input bg-card text-card-foreground",
};

/** 文字盤と針（中心が 0,0、半径 100）。 */
function Face({ x, size, tone }: { x: Shown; size: number; tone: keyof typeof TONES }) {
  const a = x.wall ? handAngles(x.wall) : null;
  return (
    <div className={cn("clockFace shrink-0 rounded-full border-2", TONES[tone])} style={{ width: size, height: size }}>
      <svg viewBox="-100 -100 200 200" className="block size-full" role="img" aria-label={spoken(x)}>
        <Dial detail={size >= 110 ? 2 : size >= 72 ? 1 : 0} />
        {a ? (
          <>
            <Hand kind="hour" deg={a.hour} from={10} to={-48} width={8} />
            <Hand kind="minute" deg={a.minute} from={12} to={-76} width={5} />
            {x.second ? <Hand kind="second" deg={a.second} from={20} to={-82} width={2} color={SECOND} /> : null}
            <circle r={5} fill={x.second ? SECOND : "currentColor"} />
          </>
        ) : null}
      </svg>
    </div>
  );
}
const SECOND = "#e5484d";

function Hand({ kind, deg, from, to, width, color = "currentColor" }: { kind: string; deg: number; from: number; to: number; width: number; color?: string }) {
  return <line data-hand={kind} y1={from} y2={to} transform={`rotate(${deg})`} stroke={color} strokeWidth={width} strokeLinecap="round" />;
}

/** 目盛りと数字（detail: 2 分の目盛りと 1〜12、1 は 12・3・6・9 だけ、0 は目盛りだけ）。1 秒ごとには描き直さない。 */
const Dial = memo(function Dial({ detail }: { detail: 0 | 1 | 2 }) {
  const ticks = Array.from({ length: 60 }, (_x, i) => i).filter((i) => detail === 2 || i % 5 === 0);
  const hours = Array.from({ length: 12 }, (_x, i) => i + 1).filter((i) => detail === 2 || (detail === 1 && i % 3 === 0));
  const r = detail === 2 ? 66 : 62;
  return (
    <g>
      {ticks.map((i) => {
        const big = i % 5 === 0;
        return <line key={i} y1={-93} y2={big ? -82 : -88} transform={`rotate(${i * 6})`} stroke="currentColor" strokeWidth={big ? (detail ? 3 : 5) : 1.2} opacity={big ? 0.9 : 0.45} />;
      })}
      {hours.map((i) => (
        <text key={i} x={Math.round(r * Math.sin((i * Math.PI) / 6) * 10) / 10} y={Math.round(-r * Math.cos((i * Math.PI) / 6) * 10) / 10} fontSize={detail === 2 ? 18 : 24} fontWeight={600} fill="currentColor"
          textAnchor="middle" dominantBaseline="central">{i}</text>
      ))}
    </g>
  );
});

// ---- デジタル ----------------------------------------------------------------------------------------

/** 時刻（午前・午後は前に小さく、秒は後ろに小さく）。 */
function Time({ x, size }: { x: Shown; size: number }) {
  return (
    <span className="clockTime inline-flex items-baseline font-semibold whitespace-nowrap tabular-nums" style={{ fontSize: size, lineHeight: 1.1 }}>
      {x.half ? <span className="mr-[0.3em] font-medium text-muted-foreground" style={{ fontSize: "0.4em" }}>{x.half}</span> : null}
      <span className="clockMinute">{x.minute}</span>
      {x.second ? <span className="clockSecond ml-[0.2em] font-medium text-muted-foreground" style={{ fontSize: "0.5em" }}>{x.second}</span> : null}
    </span>
  );
}

function DayMark({ x }: { x: Shown }) {
  const Icon = x.night ? MoonIcon : SunIcon;
  return <Icon className="size-[0.95em] shrink-0 text-muted-foreground" aria-label={x.night ? "夜" : "昼"} />;
}

function Digits({ o, list, w, h, text }: FitProps) {
  const fit = useMemo(() => fitDigits(list.length, w, h, text, o.arrange), [list.length, w, h, text, o.arrange]);
  const title = (x: Shown) => (
    <span className="inline-flex max-w-full min-w-0 items-center gap-[0.35em] font-semibold" style={{ fontSize: fit.font, lineHeight: LINE }}>
      <span className="clockName min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{x.name}</span>
      {o.night && x.wall ? <DayMark x={x} /> : null}
    </span>
  );
  if (fit.list) {
    return (
      <div className="clockList grid min-h-full auto-rows-fr items-stretch" style={{ gridTemplateColumns: fit.under ? "minmax(0, 1fr) auto" : "auto minmax(0, 1fr) auto" }}>
        {list.map((x) => (
          <div key={x.key} className="clockItem col-span-full grid grid-cols-subgrid items-center gap-x-4 border-t py-1 first:border-t-0" data-night={x.night} title={x.title}>
            {fit.under ? <div className="flex min-w-0 flex-col">{title(x)}<Sub x={x} size={fit.sub} /></div> : <>{title(x)}<div className="min-w-0"><Sub x={x} size={fit.sub} /></div></>}
            <div className="text-right"><Time x={x} size={fit.time} /></div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="clockTiles grid min-h-full content-evenly items-start gap-3" style={{ gridTemplateColumns: `repeat(${fit.cols}, minmax(0, 1fr))` }}>
      {list.map((x) => (
        <div key={x.key} className="clockItem flex min-w-0 flex-col items-center" data-night={x.night} title={x.title}>
          {title(x)}
          <Time x={x} size={fit.time} />
          <Sub x={x} size={fit.sub} className="justify-center" />
        </div>
      ))}
    </div>
  );
}

// ---- 編集の欄 ----------------------------------------------------------------------------------------

export function ClockFields({ opts, setOpts }: ViewFieldsProps) {
  const o = clockOpts(opts);
  const set = (next: Partial<ClockOpts>) => setOpts(savedClockOpts({ ...o, ...next }));
  /** 時間帯を選んでいる時計（番号）。 */
  const [open, setOpen] = useState(-1);
  const put = (i: number, c: ClockItem) => set({ clocks: o.clocks.map((x, k) => (k === i ? c : x)) });
  const move = (i: number, by: number) => {
    const list = [...o.clocks];
    [list[i], list[i + by]] = [list[i + by], list[i]];
    set({ clocks: list });
    setOpen(-1);
  };
  const missing = WORLD_CLOCKS.filter((c) => !o.clocks.some((x) => x.zone === c.zone));
  const full = o.clocks.length >= MAX_CLOCKS;
  const add = () => {
    set({ clocks: [...o.clocks, { ...(missing[0] ?? WORLD_CLOCKS[0]) }] });
    setOpen(o.clocks.length);
  };
  const now = Date.now();
  return (
    <div className="clockFields">
      <Row label="見た目">
        <Choose label="見た目" value={o.face} options={CLOCK_FACES} onChange={(v) => set({ face: v as ClockFace })} />
        {o.face === "digital" ? <Choose label="並び" value={o.arrange} options={CLOCK_ARRANGES.map(([k, l]) => [k, `並び: ${l}`])} onChange={(v) => set({ arrange: v as ClockArrange })} /> : null}
      </Row>
      <Row label="表示">
        <Check checked={o.sec} label="秒" onChange={(sec) => set({ sec })}>秒</Check>
        <Check checked={o.date} label="日付" onChange={(date) => set({ date })}>日付</Check>
        <Check checked={o.diff} label="時差" title="1 番目の時計との差（前日・翌日も）" onChange={(diff) => set({ diff })}>時差</Check>
        <Check checked={o.night} label="昼夜" title="18 時〜6 時を夜に（アナログは暗い文字盤、デジタルは月の印）" onChange={(night) => set({ night })}>昼夜</Check>
        <Check checked={o.h12} label="12 時間" title="午前・午後" onChange={(h12) => set({ h12 })}>12 時間</Check>
      </Row>
      <div className="flex items-start gap-2 py-1 text-sm">
        <span className="w-[5.5rem] shrink-0 pt-1 text-muted-foreground">時計</span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {o.clocks.map((c, i) => {
            const z = choiceOf(c);
            const wall = wallOf(c.zone, now);
            return (
              <div key={i} className="clockRow flex flex-col gap-1">
                <div className="flex items-center gap-1">
                  <Input className="h-7 w-28 shrink-0 text-xs" value={c.name} placeholder={choiceOf({ zone: c.zone, name: "" }).name} maxLength={40} aria-label={`${i + 1} 番目の名前`} onChange={(e) => put(i, { ...c, name: e.target.value })} />
                  <Button type="button" variant="outline" size="xs" className="clockZone h-7 min-w-0 flex-1 justify-between font-normal" aria-expanded={open === i} aria-label={`${i + 1} 番目の時間帯`} onClick={() => setOpen(open === i ? -1 : i)}>
                    <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{zoneLabel(z)}</span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground tabular-nums">{wall ? offsetText(wall.offset) : "不明"}<ChevronDownIcon /></span>
                  </Button>
                  <Button type="button" variant="ghost" size="icon-xs" disabled={!i} aria-label={`${i + 1} 番目を上へ`} onClick={() => move(i, -1)}><ArrowUpIcon /></Button>
                  <Button type="button" variant="ghost" size="icon-xs" disabled={i === o.clocks.length - 1} aria-label={`${i + 1} 番目を下へ`} onClick={() => move(i, 1)}><ArrowDownIcon /></Button>
                  <Button type="button" variant="ghost" size="icon-xs" disabled={o.clocks.length === 1} aria-label={`${i + 1} 番目を削除`} onClick={() => { set({ clocks: o.clocks.filter((_x, k) => k !== i) }); setOpen(-1); }}><XIcon /></Button>
                </div>
                {open === i ? <ZonePicker now={z} onPick={(to) => { put(i, chosen(c, to)); setOpen(-1); }} /> : null}
              </div>
            );
          })}
          <div className="flex flex-wrap gap-1">
            <Button type="button" variant="outline" size="xs" className="clockAdd" disabled={full} onClick={add}><PlusIcon />時計を足す</Button>
            <Button type="button" variant="outline" size="xs" className="clockWorld" disabled={full || !missing.length} title={`足りないものを足す: ${WORLD_CLOCKS.map(clockName).join("・")}`}
              onClick={() => { set({ clocks: [...o.clocks, ...missing.map((c) => ({ ...c }))].slice(0, MAX_CLOCKS) }); setOpen(-1); }}>主な都市をまとめて足す</Button>
          </div>
          <Note>{o.clocks.length} 個（{MAX_CLOCKS} 個まで）。名前を空にすると都市の名前。時差は 1 番目の時計から。時刻はこの PC の時計、夏時間は自動</Note>
        </div>
      </div>
    </div>
  );
}

const zoneLabel = (z: ZoneChoice) => (z.place && z.place !== z.name ? `${z.name}（${z.place}）` : z.name);

/** 時間帯を探して選ぶ（都市・国・UTC+9 など。↑↓ と Enter でも）。 */
function ZonePicker({ now: current, onPick }: { now: ZoneChoice; onPick: (z: ZoneChoice) => void }) {
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  const [ms] = useState(() => Date.now());
  const list = useMemo(() => (typed.trim() ? searchZones(typed, ms) : allZones()), [typed, ms]);
  const pick = (z: ZoneChoice | undefined) => { if (z) onPick(z); };
  return (
    <div className="clockPicker rounded-md border p-1">
      <Input autoFocus className="h-7 text-xs" value={typed} placeholder="都市・国・UTC+9 などで検索" aria-label="時間帯の検索"
        onChange={(e) => { setTyped(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") setAt(Math.min(list.length - 1, at + 1));
          else if (e.key === "ArrowUp") setAt(Math.max(0, at - 1));
          else if (e.key === "Enter") pick(list[at]);
          else return;
          e.preventDefault();
        }} />
      <div className="mt-1 max-h-48 overflow-auto" role="listbox" aria-label="時間帯">
        {list.map((z, i) => {
          const wall = wallOf(z.zone, ms);
          return (
            <div key={`${z.zone} ${z.name}`}>
              {i === 0 || list[i - 1].group !== z.group ? <Note className="px-2 pt-1">{z.group}</Note> : null}
              <button type="button" role="option" aria-selected={z.zone === current.zone && z.name === current.name} data-zone={z.zone}
                ref={i === at && at > 0 ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                className={cn("clockChoice flex w-full items-baseline gap-2 rounded px-2 py-0.5 text-left text-sm hover:bg-accent aria-selected:font-semibold", i === at && typed.trim() && "bg-accent")} onClick={() => pick(z)}>
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{zoneLabel(z)}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{wall ? `${offsetText(wall.offset)}　${minuteText(wall, false)}` : ""}</span>
              </button>
            </div>
          );
        })}
        {!list.length ? <Note className="px-2 py-1">該当なし</Note> : null}
      </div>
    </div>
  );
}
