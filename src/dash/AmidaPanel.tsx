// ダッシュボードの隠し部品「あみだくじ」の画面: 縦線と横線・たどる・全員の結果と、編集の窓。決め方と計算は amida.ts。
// 引いたくじ（横線・結果の置き場所・開いた人）はこの画面の中だけ（ブラウザにもダッシュボードにも残さない）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type MouseEvent, type ReactNode } from "react";
import { CopyIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { FieldRow, Note, Notice } from "@/components/app";
import { status } from "../core/esri.js";
import { scaleOf, useSeriesInk } from "../core/look";
import type { LinkMode, Panel } from "./model";
import {
  AMIDA_SPEEDS, BLANK, MAX_PEOPLE, MIN_PEOPLE, along, amidaSql, copyText as resultText, labelHeight, labelMode, makeRungs, newAmida, pace, parsePeople, parseResults, placeResults, placeRung, summary, trace,
  type AmidaSpec, type LabelMode, type Rung,
} from "./amida";
import { ROULETTE_FROMS, fairRandom, type RouletteFrom } from "./roulette";
import { Confetti } from "./RoulettePanel";
import * as st from "./state";
import { copyText } from "../export/save";
import { panelSource } from "./used";

/** 引いたくじ（パネルごと。最大化・編集の切り替えで描き直しても残す。画面の中だけ）。 */
interface Draw {
  /** 参加者と結果（変わったら引き直す）。 */
  key: string;
  rungs: Rung[];
  /** 下に置いた結果（左から）。 */
  ends: string[];
  /** たどり終えた人（上の番号、終えた順）。 */
  opened: number[];
}
const draws = new Map<string, Draw>();
const newDraw = (key: string, n: number, results: string[], blank: string): Draw => ({ key, rungs: makeRungs(n, fairRandom), ends: placeResults(results, n, blank, fairRandom), opened: [] });

/** 新しいあみだくじのパネル（参加者は手で書く）。 */
export function blankAmida(): Panel {
  const p = st.blankPanel("amida");
  return { ...p, title: "あみだくじ", data: "", text: "", build: null, link: "filter", amida: newAmida() };
}

/** 人の色（グラフの --s1〜--s8）。 */
const colorOf = (i: number) => `var(--s${(i % 8) + 1})`;
const f1 = (v: number) => Math.round(v * 10) / 10;
const pointsText = (list: readonly [number, number][]) => list.map(([x, y]) => `${f1(x)},${f1(y)}`).join(" ");

/** いちばん長い名前と結果の幅（px）を、この PC のフォントで測る。 */
function useWidest(box: HTMLElement | null, names: readonly string[], ends: readonly string[]): [number, number] | null {
  const [widest, setWidest] = useState<[number, number] | null>(null);
  const key = JSON.stringify([names, [...ends].sort()]);
  useLayoutEffect(() => {
    if (!box) return;
    const ruler = document.createElement("div");
    ruler.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
    box.append(ruler);
    const k = scaleOf(box);
    const longest = (list: readonly string[], cls: string) => Math.max(0, ...list.map((x) => {
      const s = document.createElement("span");
      s.className = cls;
      s.textContent = x;
      ruler.append(s);
      return s.getBoundingClientRect().width / k;
    }));
    setWidest([longest(names, NAME_TEXT), longest(ends, END_TEXT)]);
    ruler.remove();
  }, [box, key]);
  return widest;
}
const NAME_TEXT = "text-[13px] font-semibold";
const END_TEXT = "text-xs font-semibold";
const LABEL_CLASS: Record<LabelMode, string> = {
  one: "block max-w-full overflow-hidden text-ellipsis whitespace-nowrap",
  two: "line-clamp-2 text-center leading-tight wrap-anywhere",
  // 高さは札いっぱいに決める（中身に合わせると、縦書きの高さの見積もりが外れて文字が消えることがある）
  tall: "h-full overflow-hidden text-center leading-none text-ellipsis whitespace-nowrap [writing-mode:vertical-rl]",
};

/** 線を描く 1 枚（色は囲みの color に。書き出しの絵は CSS の変数を解けないので、線は currentColor で描く）。 */
function Lines({ w, h, color, className, opacity = 1, front, children }: { w: number; h: number; color?: string; className?: string; opacity?: number; front?: boolean; children: ReactNode }) {
  return (
    <div className={cn("pointer-events-none absolute inset-0 transition-opacity", className)} style={{ color, opacity, zIndex: front ? 1 : undefined }}>
      <svg width={w} height={h} aria-hidden="true" style={{ display: "block" }}>{children}</svg>
    </div>
  );
}

export function AmidaBody({ p, r }: { p: Panel; r: st.PanelResult | undefined }) {
  const spec = p.amida ?? newAmida();
  const a = r?.answer;
  const all = useMemo(
    () => (spec.from === "data" ? (a ? a.rows.map((x) => String(x[0] ?? "").trim()).filter(Boolean) : []) : parsePeople(spec.people)),
    [spec.from, spec.people, a],
  );
  const people = useMemo(() => all.slice(0, MAX_PEOPLE), [all]);
  const results = useMemo(() => parseResults(spec.results), [spec.results]);
  if (spec.from === "data") {
    if (!p.data || !spec.column) return <Empty>参加者の列なし{st.editing.value ? "（「編集…」で選択）" : ""}</Empty>;
    if (r?.state === "error" && !a) return <Notice tone="bad" className="m-1">{r.error}</Notice>;
    if (!a) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  }
  if (people.length < MIN_PEOPLE) return <Empty>参加者が {people.length} 人（{MIN_PEOPLE} 人から）</Empty>;
  if (!results.length) return <Empty>結果なし{st.editing.value ? "（「編集…」で入力）" : ""}</Empty>;
  return <Board p={p} spec={spec} people={people} results={results} more={all.length > MAX_PEOPLE} />;
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="flex h-full items-center justify-center"><Note>{children}</Note></div>;
}

function Board({ p, spec, people, results, more }: { p: Panel; spec: AmidaSpec; people: string[]; results: string[]; more: boolean }) {
  const ink = useSeriesInk();
  const n = people.length;
  const key = JSON.stringify([people, results, spec.blank]);
  const [kept, setKept] = useState<Draw | undefined>(() => draws.get(p.id));
  const fresh = useMemo(() => newDraw(key, n, results, spec.blank), [key]);
  const d = kept?.key === key ? kept : fresh;
  useEffect(() => { draws.set(p.id, d); }, [p.id, d]);

  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [[w, h], setSize] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    if (!box) return;
    const ro = new ResizeObserver(() => setSize([box.clientWidth, box.clientHeight]));
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);
  const widest = useWidest(box, people, d.ends);

  // 並べ方: 名前・線・結果
  const gap = w / n;
  const nameMode = labelMode(widest?.[0] ?? 0, gap);
  const endMode = labelMode(widest?.[1] ?? 0, gap);
  const nameH = labelHeight(nameMode, widest?.[0] ?? 0, h);
  const endH = labelHeight(endMode, widest?.[1] ?? 0, h);
  const top = nameH + 3;
  const high = Math.max(24, h - nameH - endH - 6);
  const x = (i: number) => (i + 0.5) * gap;
  const px = ([i, y]: [number, number]): [number, number] => [x(i), top + y * high];
  const cardW = Math.min(gap - 4, 140);

  const paths = useMemo(() => people.map((_name, i) => trace(d.rungs, i)), [d.rungs, n]);
  const got = paths.map((t) => d.ends[t.end]);
  const opened = new Set(d.opened);
  const done = opened.size === n;

  // たどる動き（点の並びは毎回いまの大きさで計算し、線に直接書く）
  const [running, setRunning] = useState<number[]>([]);
  const runs = useRef(new Map<number, number>());
  const frame = useRef(0);
  const lines = useRef(new Map<number, SVGPolylineElement>());
  const dots = useRef(new Map<number, SVGCircleElement>());
  const live = useRef({ d, paths, px, speed: spec.speed });
  live.current = { d, paths, px, speed: spec.speed };
  const [focus, setFocus] = useState<number | null>(null);
  const [last, setLast] = useState<number | null>(null);
  const [ghost, setGhost] = useState<Rung | null>(null);
  const [party, setParty] = useState(0);
  useEffect(() => {
    if (!party) return;
    const t = setTimeout(() => setParty(0), 2200);
    return () => clearTimeout(t);
  }, [party]);
  const stop = () => {
    cancelAnimationFrame(frame.current);
    runs.current.clear();
  };
  useEffect(() => {
    // 参加者・結果が変わったら、動いているものは止めて新しいくじに
    setRunning([]);
    setLast(null);
    setFocus(null);
    return stop;
  }, [key]);

  const finish = (list: number[]) => {
    const now = live.current.d;
    const next = { ...now, opened: [...now.opened, ...list.filter((i) => !now.opened.includes(i))] };
    live.current.d = next;
    setKept(next);
    setRunning([...runs.current.keys()]);
    setLast(list[list.length - 1]);
    // 紙吹雪: はずれのあるくじは当たりに着いたとき、ほかは全員そろったとき
    const hit = now.ends.includes(spec.blank) && list.some((i) => now.ends[live.current.paths[i].end] !== spec.blank);
    if (hit || next.opened.length === now.ends.length) setParty((v) => v + 1);
  };
  const step = (t: number) => {
    const { paths: ways, px: at, speed } = live.current;
    const ms = AMIDA_SPEEDS.find(([k]) => k === speed)?.[2] ?? 3000;
    const ended: number[] = [];
    for (const [i, t0] of runs.current) {
      const k = (t - t0) / ms;
      if (k >= 1) {
        ended.push(i);
        continue;
      }
      const pts = along(ways[i].points.map(at), pace(k, speed));
      lines.current.get(i)?.setAttribute("points", pointsText(pts));
      const [cx, cy] = pts[pts.length - 1];
      dots.current.get(i)?.setAttribute("transform", `translate(${f1(cx)} ${f1(cy)})`);
    }
    for (const i of ended) runs.current.delete(i);
    if (ended.length) finish(ended);
    if (runs.current.size) frame.current = requestAnimationFrame(step);
  };
  const go = (list: number[]) => {
    const next = list.filter((i) => !opened.has(i) && !runs.current.has(i));
    if (!next.length) return;
    setGhost(null);
    // 動きを減らす設定では、動かさずに開く
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      finish(next);
      return;
    }
    const idle = !runs.current.size;
    const t0 = performance.now();
    for (const i of next) runs.current.set(i, t0);
    setRunning([...runs.current.keys()]);
    if (idle) frame.current = requestAnimationFrame(step);
  };
  const redraw = () => {
    stop();
    setRunning([]);
    setLast(null);
    setFocus(null);
    setKept(newDraw(key, n, results, spec.blank));
  };
  const copy = () => {
    const say = () => status("あみだくじの結果をコピー");
    const fail = () => status("コピーに失敗", "warn");
    void copyText(resultText(p.title, people, got), panelSource(p)).then(say, fail);
  };

  // 始める前だけ、線の間を押して横線を足せる
  const adding = !opened.size && !running.length;
  const spot = (e: PointerEvent | MouseEvent): Rung | null => {
    const b = e.currentTarget.getBoundingClientRect();
    return placeRung(d.rungs, Math.min(n - 2, Math.max(0, Math.floor((e.clientX - b.left) / scaleOf(e.currentTarget) / gap))), (e.clientY - b.top) / b.height);
  };
  const rung = (g: Rung, i: number | string, dashed = false) => {
    const [[x0, y0], [x1]] = [px([g.gap, g.at]), px([g.gap + 1, g.at])];
    return <line key={i} x1={f1(x0)} x2={f1(x1)} y1={f1(y0)} y2={f1(y0)} stroke="currentColor" strokeWidth={3} strokeDasharray={dashed ? "5 4" : undefined} />;
  };
  /** 強調する人（開いた人の名前・結果に重ねたとき）。 */
  const front = focus !== null && opened.has(focus) ? focus : null;
  const say = front ?? (done ? null : last);
  const ready = w > 0 && h > 0 && widest !== null;
  const text = summary(people, got, spec.blank);
  return (
    <div className="amidaBody relative flex h-full min-h-0 flex-col items-center gap-1 overflow-hidden" data-count={n} data-rungs={d.rungs.length}>
      <div ref={setBox} className="relative min-h-0 w-full flex-1 overflow-hidden">
        {ready ? (
          <>
            <Lines w={w} h={h} className="text-muted-foreground/45">
              {people.map((_name, i) => {
                const [[lx, y0], [, y1]] = [px([i, 0]), px([i, 1])];
                return <line key={i} x1={f1(lx)} x2={f1(lx)} y1={f1(y0)} y2={f1(y1)} stroke="currentColor" strokeWidth={3} />;
              })}
              {d.rungs.map((g, i) => rung(g, i))}
            </Lines>
            {ghost && adding ? <Lines w={w} h={h} className="text-primary">{rung(ghost, "ghost", true)}</Lines> : null}
            {[...d.opened, ...running].map((i) => (
              <Lines key={i} w={w} h={h} color={colorOf(i)} opacity={front !== null && front !== i ? 0.12 : 1} front={front === i}>
                {opened.has(i) ? (
                  <polyline key="done" className="amidaTrace" points={pointsText(paths[i].points.map(px))} fill="none" stroke="currentColor" strokeWidth={front === i ? 6 : 4.5} strokeLinejoin="round" strokeLinecap="round" />
                ) : (
                  <g key="run">
                    <polyline ref={(el) => { if (el) lines.current.set(i, el); else lines.current.delete(i); }} fill="none" stroke="currentColor" strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" />
                    <circle ref={(el) => { if (el) dots.current.set(i, el); else dots.current.delete(i); }} transform={`translate(${px([i, 0]).map(f1).join(" ")})`} r={8} fill="currentColor" stroke="var(--card)" strokeWidth={2.5} />
                  </g>
                )}
              </Lines>
            ))}
            {adding ? (
              <div className="amidaAdd absolute cursor-pointer" title="押して横線を追加" style={{ left: x(0), width: x(n - 1) - x(0), top, height: high }}
                onPointerMove={(e) => setGhost(spot(e))} onPointerLeave={() => setGhost(null)}
                onClick={(e) => {
                  const g = spot(e);
                  if (g) setKept({ ...d, rungs: [...d.rungs, g] });
                  setGhost(null);
                }} />
            ) : null}
            {people.map((name, i) => {
              const on = opened.has(i) || running.includes(i);
              return (
                <button key={i} type="button" className={cn("amidaName absolute top-0 flex items-center justify-center overflow-hidden rounded-md border transition-opacity", NAME_TEXT, on ? "border-transparent" : "bg-card hover:bg-accent")}
                  style={{ left: x(i) - cardW / 2, width: cardW, height: nameH, ...(on ? { background: colorOf(i), color: ink[i % 8] } : {}), opacity: front !== null && front !== i ? 0.35 : 1 }}
                  title={opened.has(i) ? `${name}: ${got[i]}` : `${name}（押してたどる）`} aria-label={opened.has(i) ? `${name}: ${got[i]}` : `${name} をたどる`}
                  onClick={() => (opened.has(i) ? setFocus(i) : go([i]))} onPointerEnter={() => setFocus(i)} onPointerLeave={() => setFocus(null)} onBlur={() => setFocus(null)}>
                  <span className={LABEL_CLASS[nameMode]}>{name}</span>
                </button>
              );
            })}
            {d.ends.map((label, c) => {
              const who = d.opened.find((i) => paths[i].end === c);
              const hit = who !== undefined && label !== spec.blank;
              return (
                <div key={c} className={cn("amidaEnd absolute bottom-0 flex items-center justify-center overflow-hidden rounded-md border transition-opacity", END_TEXT,
                  hit ? "border-2 border-amber-400 bg-amber-50 text-foreground dark:bg-amber-400/15" : "bg-muted text-muted-foreground")}
                  style={{ left: x(c) - cardW / 2, width: cardW, height: endH, opacity: front !== null && front !== who ? 0.35 : 1 }}
                  title={who === undefined ? "まだ分からない" : `${label}: ${people[who]}`}
                  onPointerEnter={() => setFocus(who ?? null)} onPointerLeave={() => setFocus(null)}>
                  {who === undefined ? "？" : <span className={LABEL_CLASS[endMode]}>{label}</span>}
                </div>
              );
            })}
          </>
        ) : null}
        {party ? <Confetti key={party} size={Math.min(w, h)} /> : null}
      </div>
      <div className="amidaResult flex h-10 w-full shrink-0 items-center justify-center overflow-hidden px-1 text-center" aria-live="polite">
        {say !== null && !(running.length && front === null) ? (
          <span className="overflow-hidden text-ellipsis whitespace-nowrap" title={`${people[say]}: ${got[say]}`}>
            <b className="amidaWho text-lg">{people[say]}</b><span className="mx-1 text-sm text-muted-foreground">は</span><b className="amidaGot text-lg">{got[say]}</b>
          </span>
        ) : running.length ? (
          <span className="text-sm text-muted-foreground">{running.length === 1 ? `${people[running[0]]} をたどり中` : `${running.length} 人をたどり中`}</span>
        ) : done ? (
          <span className="amidaSummary line-clamp-2 text-sm font-medium" title={text}>{text}</span>
        ) : (
          <span className="text-sm text-muted-foreground">名前を押してたどる{adding ? <><br /><span className="text-xs">始める前なら、線の間を押して横線を追加</span></> : null}</span>
        )}
      </div>
      {more ? <Note className="shrink-0">先頭の {MAX_PEOPLE} 人だけ（ほかのパネルで絞り込むと変わる）</Note> : null}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-1.5">
        {done ? (
          <>
            <Button size="xs" className="amidaRedraw" onClick={redraw}>引き直す</Button>
            <Button variant="outline" size="xs" className="amidaCopy" onClick={copy}><CopyIcon />結果をコピー</Button>
          </>
        ) : (
          <>
            <Button size="xs" className="amidaAll" disabled={opened.size + running.length >= n} onClick={() => go(people.map((_name, i) => i))}>{opened.size || running.length ? "残りの結果" : "全員の結果"}</Button>
            <Button variant="outline" size="xs" className="amidaRedraw" title="横線と結果の置き場所を新しく" onClick={redraw}>引き直す</Button>
          </>
        )}
      </div>
    </div>
  );
}

// ---- 編集の窓 ----------------------------------------------------------------------------------------

/** あみだくじのパネルの編集（パネルの編集の窓の代わり）。 */
export function AmidaEditor({ open }: { open: Panel }) {
  const [p, setP] = useState<Panel>(() => ({ ...open }));
  const spec = p.amida ?? newAmida();
  const set = (patch: Partial<Panel>) => setP({ ...p, ...patch });
  const setSpec = (patch: Partial<AmidaSpec>) => setP({ ...p, amida: { ...spec, ...patch } });
  const dataNames = st.layout.value.data.map((d) => d.name);
  const data = p.data || dataNames[0] || "";
  const dcols = data ? st.dataColumns(data) : [];
  const hand = spec.from === "hand";
  const n = hand ? parsePeople(spec.people).length : 0;
  const results = parseResults(spec.results);
  const blank = spec.blank.trim() || BLANK;
  const close = () => { st.editorPanel.value = null; };
  const ok = results.length > 0 && (hand ? n >= MIN_PEOPLE && n <= MAX_PEOPLE : Boolean(data && spec.column));
  const finish = (): Panel => {
    const { note, ...rest } = p;
    const fromData = !hand && data;
    return {
      ...rest, ...(note?.trim() ? { note } : {}), title: p.title.trim() ? p.title : "あみだくじ", lang: "sql", build: null, pick: null, script: "",
      data: fromData ? data : "", text: fromData ? amidaSql(data, spec) : "", link: fromData ? (p.link === "none" ? "none" : "filter") : "filter",
      amida: { ...spec, blank, ...(hand ? { column: "" } : { people: "" }) },
    };
  };
  const rest = !hand ? `人数より少ない分は「${blank}」、多い分はくじで外れる` : !n || !results.length ? "" : results.length < n ? `残り ${n - results.length} 本は「${blank}」` : results.length > n ? `人数より ${results.length - n} 本多い（くじで外れる）` : "人数と同じ";
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>パネルの編集（あみだくじ）</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="題">
            <Input className="h-8" value={p.title} aria-label="題" placeholder="あみだくじ" onChange={(e) => set({ title: e.target.value })} />
          </FieldRow>
          <FieldRow label="参加者">
            <NativeSelect size="sm" value={spec.from} aria-label="参加者の作り方" onChange={(e) => {
              const from = e.target.value as RouletteFrom;
              setP({ ...p, data: from === "data" ? data : "", amida: { ...spec, from } });
            }}>
              {ROULETTE_FROMS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          {hand ? (
            <FieldRow label="" note={<span className={n > MAX_PEOPLE ? "text-destructive" : undefined}>{`1 行に 1 人。${MIN_PEOPLE}〜${MAX_PEOPLE} 人（今 ${n} 人）`}</span>}>
              <Textarea rows={6} value={spec.people} aria-label="参加者" placeholder={"佐藤\n鈴木\n田中"} onChange={(e) => setSpec({ people: e.target.value })} />
            </FieldRow>
          ) : (
            <>
              {!dataNames.length ? <Notice tone="warn">データなし（ダッシュボードの「データ…」で追加すると、その列の値を参加者に）</Notice> : null}
              <FieldRow label="データ" note={`ほかのパネルで絞り込んだあとの値が参加者（${MAX_PEOPLE} 人まで）`}>
                <NativeSelect size="sm" value={data} aria-label="データ" onChange={(e) => set({ data: e.target.value })}>
                  {dataNames.map((x) => <NativeSelectOption key={x} value={x}>データ「{x}」</NativeSelectOption>)}
                </NativeSelect>
              </FieldRow>
              <FieldRow label="列">
                <NativeSelect size="sm" value={spec.column} aria-label="参加者の列" onChange={(e) => setSpec({ column: e.target.value })}>
                  <NativeSelectOption value="">列を選択</NativeSelectOption>
                  {(spec.column && !dcols.includes(spec.column) ? [spec.column, ...dcols] : dcols).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
                </NativeSelect>
              </FieldRow>
              <FieldRow label="ほかの選択で">
                <NativeSelect size="sm" value={p.link === "none" ? "none" : "filter"} aria-label="ほかの選択で" onChange={(e) => set({ link: e.target.value as LinkMode })}>
                  <NativeSelectOption value="filter">参加者を絞り込む</NativeSelectOption>
                  <NativeSelectOption value="none">連動しない（すべての値が参加者）</NativeSelectOption>
                </NativeSelect>
              </FieldRow>
            </>
          )}
          <FieldRow label="結果" note={`1 行に 1 つ。「当番 *2」で 2 本${rest ? `。${rest}` : ""}`}>
            <Textarea rows={4} value={spec.results} aria-label="結果" placeholder={"朝の当番\n昼の当番\n夜の当番"} onChange={(e) => setSpec({ results: e.target.value })} />
          </FieldRow>
          <FieldRow label="足りない分">
            <Input className="h-8" value={spec.blank} aria-label="足りない分" placeholder={BLANK} onChange={(e) => setSpec({ blank: e.target.value })} />
          </FieldRow>
          <FieldRow label="たどる時間">
            <NativeSelect size="sm" value={spec.speed} aria-label="たどる時間" onChange={(e) => setSpec({ speed: e.target.value as AmidaSpec["speed"] })}>
              {AMIDA_SPEEDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="説明" note="題の横の ⓘ で出す">
            <Textarea rows={2} value={p.note ?? ""} aria-label="説明" onChange={(e) => set({ note: e.target.value })} />
          </FieldRow>
          <Note className="pt-1">結果の置き場所は偏りのない乱数で決める。引いた結果はこの画面の中だけ（ブラウザにもダッシュボードにも残さない）</Note>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button id="panelApply" disabled={!ok} onClick={() => { st.putPanel(finish()); close(); }}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
