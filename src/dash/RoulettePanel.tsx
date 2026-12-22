// ダッシュボードの隠し部品「ルーレット」の画面: 円盤（SVG）・回す・当たり・紙吹雪と、編集の窓。決め方と計算は roulette.ts。
// 回したあとの様子（回転・当たり・これまで・外した候補）はこの画面の中だけ（ブラウザにもダッシュボードにも残さない）。
import { useEffect, useMemo, useRef, useState } from "react";
import { signal } from "@preact/signals-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, FieldRow, Note, Notice } from "@/components/app";
import type { LinkMode, Panel } from "./model";
import {
  CALM_MS, MAX_HISTORY, ROULETTE_FROMS, ROULETTE_SPEEDS, ROULETTE_WEIGHS, type RouletteFrom, type RouletteSpec, type RouletteWeigh, type Slice,
  ease, fairRandom, fitLabel, newRoulette, norm, parseItems, pickIndex, rouletteSql, sliceAngles, sliceAt, sliceColors, slicesOfAnswer, stopAt,
} from "./roulette";
import * as st from "./state";

/** 隠しコマンドで隠し部品（ルーレット・あみだくじ）を「パネルを追加」に出した（ページを開いている間だけ。ブラウザには残さない）。 */
export const secretShown = signal(false);

/** 回したあとの様子（パネルごと。最大化・編集の切り替えで描き直しても残す。画面の中だけ）。 */
interface Spun {
  rotation: number;
  winner: string;
  history: string[];
  out: string[];
}
const spun = new Map<string, Spun>();
const NONE: Spun = { rotation: 0, winner: "", history: [], out: [] };

/** 新しいルーレットのパネル（候補は手で書く）。 */
export function blankRoulette(): Panel {
  const p = st.blankPanel("roulette");
  return { ...p, title: "ルーレット", data: "", text: "", build: null, link: "filter", roulette: newRoulette() };
}

/** 円盤の半径（SVG の単位。viewBox は -112〜112）。 */
const R = 100;
const HUB = 0.2;

/** 上から時計回りの角度 → 円盤の上の点。 */
const at = (deg: number, r: number): [number, number] => [r * Math.sin((deg * Math.PI) / 180), -r * Math.cos((deg * Math.PI) / 180)];
const f1 = (v: number) => Math.round(v * 100) / 100;

function slicePath(s: number, e: number): string {
  const [x0, y0] = at(s, R);
  const [x1, y1] = at(e, R);
  return `M0 0L${f1(x0)} ${f1(y0)}A${R} ${R} 0 ${e - s > 180 ? 1 : 0} 1 ${f1(x1)} ${f1(y1)}Z`;
}

/** 濃い文字にする扇の色（--s3 緑・--s4 黄・--s5 桃は白い文字が読みにくい）。 */
const DARK_TEXT = new Set([2, 3, 4]);

/** 文字の幅の見当（文字の大きさを 1 として。漢字・かなは 1、英数字は 0.62）。 */
const textEm = (label: string) => [...label].reduce((w, c) => w + (/[\u0000-\u00ff]/.test(c) ? 0.62 : 1), 0);

/**
 * 扇の文字の大きさ（扇の中ほどの弧の太さと、真ん中の丸から縁までの長さに入る大きさの小さいほう。5.5 より小さくなるときは 5.5 で … で切る。
 * 扇が細すぎるときは 0 = 書かない）。
 */
function labelSize(span: number, label: string): number {
  const arc = 0.6 * R * ((span * Math.PI) / 180) * 0.62;
  if (arc < 5) return 0;
  return Math.max(5.5, Math.min(13, arc, LABEL_ROOM / textEm(label)));
}
/** 扇の文字を書ける長さ（真ん中の丸の外から縁の手前まで）。 */
const LABEL_ROOM = 0.74 * R;
/** 文字の中ほどの位置（真ん中から）。 */
const LABEL_AT = 0.595 * R;

/** 書く文字（入らないときは … で切る）。 */
function labelText(label: string, size: number): string {
  if (textEm(label) * size <= LABEL_ROOM) return label;
  const chars = [...label];
  let n = chars.length;
  while (n > 1 && (textEm(chars.slice(0, n).join("")) + 1) * size > LABEL_ROOM) n--;
  return fitLabel(label, n + 1);
}

export function RouletteBody({ p, r }: { p: Panel; r: st.PanelResult | undefined }) {
  const spec = p.roulette ?? newRoulette();
  const [state, setState] = useState<Spun>(() => spun.get(p.id) ?? NONE);
  const save = (s: Spun) => {
    spun.set(p.id, s);
    setState(s);
  };
  const [spinning, setSpinning] = useState(false);
  /** 回している間の候補（回し始めたときのまま。途中で読み直しても止まる先を変えない）。 */
  const [frozen, setFrozen] = useState<Slice[] | null>(null);
  const [party, setParty] = useState(0);
  /** 輪を置く枠（候補の読み込み中は出さないので、出たときに大きさを測り始める。2026-12-20 不具合: 答えの前に作られると輪が出なかった）。 */
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const wheel = useRef<SVGGElement>(null);
  const pointer = useRef<SVGPathElement>(null);
  const live = useRef<HTMLSpanElement>(null);
  const frame = useRef(0);
  const [size, setSize] = useState(0);
  useEffect(() => {
    const el = box;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize(Math.max(0, Math.floor(Math.min(el.clientWidth, el.clientHeight)) - 2)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [box]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useEffect(() => {
    if (!party) return;
    const t = setTimeout(() => setParty(0), 2200);
    return () => clearTimeout(t);
  }, [party]);

  const a = r?.answer;
  const all = useMemo(
    () => (spec.from === "data" ? (a ? slicesOfAnswer(a.columns, a.rows, spec.weigh) : []) : parseItems(spec.items)),
    [spec.from, spec.items, spec.weigh, a],
  );
  const now = all.filter((x) => !state.out.includes(x.label));
  const slices = frozen ?? now;
  const angles = useMemo(() => sliceAngles(slices), [slices]);
  const colors = useMemo(() => sliceColors(slices.length), [slices.length]);

  /** 回す（drop: 前の当たりを外してから）。 */
  const spin = (drop: boolean) => {
    if (spinning) return;
    const out = drop && state.winner && !state.out.includes(state.winner) ? [...state.out, state.winner] : state.out;
    const list = all.filter((x) => !out.includes(x.label));
    const i = pickIndex(list.map((x) => x.weight), fairRandom());
    if (i < 0) {
      save({ ...state, out });
      return;
    }
    const ang = sliceAngles(list);
    const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const [, , ms, turns] = ROULETTE_SPEEDS.find(([k]) => k === spec.speed) ?? ROULETTE_SPEEDS[1];
    const from = state.rotation;
    const to = stopAt(from, ang[i], calm ? 1 : turns, fairRandom());
    const time = calm ? CALM_MS : ms;
    const winner = list[i].label;
    setFrozen(list);
    setSpinning(true);
    save({ ...state, out, winner: "" });
    const t0 = performance.now();
    let last = -1;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / time);
      const deg = from + (to - from) * ease(k, spec.speed);
      wheel.current?.setAttribute("transform", `rotate(${f1(deg)})`);
      const under = sliceAt(deg, ang);
      if (under !== last) {
        last = under;
        if (live.current) live.current.textContent = list[under]?.label ?? "";
        const el = pointer.current;
        if (el && !calm && k < 1 && typeof el.animate === "function" && !el.getAnimations().length) {
          el.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(-22deg)" }, { transform: "rotate(0deg)" }], { duration: 110 });
        }
      }
      if (k < 1) {
        frame.current = requestAnimationFrame(step);
        return;
      }
      setSpinning(false);
      setFrozen(null);
      const next = { rotation: to, winner, out, history: [winner, ...(spun.get(p.id) ?? state).history].slice(0, MAX_HISTORY) };
      save(next);
      if (!calm) setParty((n) => n + 1);
      // 当たりでほかのパネルを絞り込む（データの候補のとき。同じ当たりがもう選ばれていれば、そのまま）
      if (spec.from === "data" && spec.link && p.data) {
        const ans = st.results.peek()[p.id]?.answer;
        const row = ans ? ans.rows.findIndex((x) => String(x[0]) === winner) : -1;
        const own = st.selections.peek().find((x) => x.panel === p.id);
        const same = own && !own.not && own.tuples.length === 1 && own.tuples[0].length === 1 && String(own.tuples[0][0]) === winner;
        if (row >= 0 && !same) st.selectRowsAs(p, [row], `ルーレット「${winner}」`);
      }
    };
    frame.current = requestAnimationFrame(step);
  };

  // 回転は描き直しても止めた位置のまま（回している間は step が動かす）
  useEffect(() => {
    if (!spinning) wheel.current?.setAttribute("transform", `rotate(${f1(state.rotation)})`);
  });

  if (spec.from === "data") {
    if (!p.data || !spec.column) return <Note className="m-auto">候補の列なし{st.editing.value ? "（「編集…」で選択）" : ""}</Note>;
    if (r?.state === "error" && !a) return <Notice tone="bad" className="m-1">{r.error}</Notice>;
    if (!a) return <div className="m-auto"><Spinner /></div>;
  }
  const restore = state.out.length ? (
    <Button variant="ghost" size="xs" className="rouletteRestore" disabled={spinning} onClick={() => save({ ...state, out: [] })}>外した {state.out.length} 件を戻す</Button>
  ) : null;
  if (!slices.length) {
    return (
      <div className="m-auto flex flex-col items-center gap-2 text-center">
        <Note>{state.out.length ? "候補をすべて外した" : `候補なし${st.editing.value ? "（「編集…」で候補を入力）" : ""}`}</Note>
        {restore}
      </div>
    );
  }
  const hub = Math.max(28, size * HUB * (R / 112));
  const won = !spinning && state.winner ? slices.findIndex((x) => x.label === state.winner) : -1;
  return (
    <div className="rouletteBody relative flex h-full min-h-0 flex-col items-center gap-1 overflow-hidden" data-count={slices.length}>
      <div ref={setBox} className="relative flex min-h-0 w-full flex-1 items-center justify-center">
        {size > 0 ? (
          <div className="relative" style={{ width: size, height: size }}>
            <svg viewBox="-112 -112 224 224" width={size} height={size} role="img" aria-label={`ルーレット（候補 ${slices.length} 件）`}>
              <g ref={wheel} className="rouletteWheel">
                {slices.length === 1 ? (
                  <circle r={R} style={{ fill: "var(--s1)" }} className={cn("rouletteSlice", won === 0 && "won")} data-label={slices[0].label} />
                ) : (
                  angles.map(([s, e], i) => (
                    <path key={`${slices[i].label}\u0000${i}`} d={slicePath(s, e)} data-label={slices[i].label} className={cn("rouletteSlice", i === won && "won")}
                      style={{ fill: `var(--s${colors[i] + 1})` }} stroke="var(--card)" strokeWidth={slices.length > 120 ? 0 : 0.8} />
                  ))
                )}
                {/* 当たりの扇は少し大きく、縁取りして上に */}
                {won >= 0 && slices.length > 1 ? (
                  <path d={slicePath(angles[won][0], angles[won][1])} transform="scale(1.05)" style={{ fill: `var(--s${colors[won] + 1})` }}
                    stroke="var(--foreground)" strokeWidth={1.6} strokeLinejoin="round" pointerEvents="none" />
                ) : null}
                {angles.map(([s, e], i) => {
                  const one = slices.length === 1;
                  const label = slices[i].label;
                  const fs = one ? Math.max(6, Math.min(13, (1.4 * R) / textEm(label))) : labelSize(e - s, label);
                  if (!fs || size < 110) return null;
                  const mid = (s + e) / 2;
                  // 止まっているとき左半分に来る文字は、逆さにならないように回す
                  const flip = norm(mid + state.rotation) > 180;
                  const place = one ? "translate(0 -55)" : `rotate(${f1(mid - 90)}) translate(${f1(LABEL_AT * (i === won ? 1.05 : 1))} 0)${flip ? " rotate(180)" : ""}`;
                  return (
                    <text key={i} transform={place} textAnchor="middle" dominantBaseline="central"
                      fontSize={f1(fs)} fontWeight={700} fill={DARK_TEXT.has(one ? 0 : colors[i]) ? "#18181b" : "#ffffff"} pointerEvents="none">
                      {one ? fitLabel(label, Math.max(2, Math.floor((1.4 * R) / fs))) : labelText(label, fs)}
                    </text>
                  );
                })}
              </g>
              <circle r={R + 3} fill="none" stroke="var(--foreground)" strokeWidth={3} />
              <path ref={pointer} d="M-9 -111 L9 -111 L0 -88 Z" fill="var(--foreground)" style={{ transformBox: "fill-box", transformOrigin: "50% 0%" }} />
            </svg>
            <button type="button" className="rouletteSpin absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-foreground bg-card text-sm font-bold shadow-sm hover:bg-muted disabled:opacity-100"
              style={{ width: hub, height: hub, fontSize: Math.max(11, Math.min(16, hub / 3.2)) }}
              disabled={spinning} aria-label="回す" title="回す（Space・Enter）" onPointerDown={(e) => e.stopPropagation()} onClick={() => spin(spec.drop)}>
              回す
            </button>
          </div>
        ) : null}
        {party ? <Confetti key={party} size={size} /> : null}
      </div>
      <div className="rouletteResult flex min-h-7 max-w-full items-baseline gap-1.5 overflow-hidden px-1" aria-live="polite">
        {spinning ? (
          <span ref={live} className="overflow-hidden text-base font-semibold text-ellipsis whitespace-nowrap text-muted-foreground" />
        ) : state.winner ? (
          <>
            <span className="rouletteWinner overflow-hidden text-xl font-bold text-ellipsis whitespace-nowrap" title={state.winner}>{state.winner}</span>
            <span className="shrink-0 text-sm text-muted-foreground">に決定！</span>
          </>
        ) : (
          <span className="text-sm text-muted-foreground">真ん中を押して回す</span>
        )}
      </div>
      {state.history.length > 1 && !spinning ? (
        <Note className="max-w-full overflow-hidden text-center text-ellipsis whitespace-nowrap" title="この画面を開いている間だけ">
          これまで: {[...state.history].reverse().join(" → ")}
        </Note>
      ) : null}
      <div className="flex flex-wrap items-center justify-center gap-1.5">
        {state.winner && !spinning ? <Button size="xs" className="rouletteAgain" onClick={() => spin(spec.drop)}>もう一度回す</Button> : null}
        {state.winner && !spinning && !spec.drop && now.length > 1 ? <Button variant="outline" size="xs" className="rouletteDrop" onClick={() => spin(true)}>当たりを外して回す</Button> : null}
        {restore}
      </div>
    </div>
  );
}

/** 紙吹雪（あみだくじも使う。止まったときに少しだけ。動きを減らす設定では出さない: styles.css の .rouletteBit）。 */
export function Confetti({ size }: { size: number }) {
  const bits = useMemo(() => Array.from({ length: 36 }, (_x, i) => {
    const r = () => fairRandom();
    return {
      dx: `${Math.round((r() - 0.5) * size * 1.1)}px`, dy: `${Math.round(-size * 0.35 + r() * size * 0.85)}px`,
      rot: `${Math.round((r() - 0.5) * 720)}deg`, delay: `${Math.round(r() * 180)}ms`, color: `var(--s${(i % 8) + 1})`,
    };
  }), [size]);
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {bits.map((b, i) => (
        <span key={i} className="rouletteBit" style={{ background: b.color, ["--dx" as string]: b.dx, ["--dy" as string]: b.dy, ["--rot" as string]: b.rot, ["--delay" as string]: b.delay }} />
      ))}
    </div>
  );
}

// ---- 編集の窓 ----------------------------------------------------------------------------------------

/** ルーレットのパネルの編集（パネルの編集の窓の代わり）。 */
export function RouletteEditor({ open }: { open: Panel }) {
  const [p, setP] = useState<Panel>(() => ({ ...open }));
  const spec = p.roulette ?? newRoulette();
  const set = (patch: Partial<Panel>) => setP({ ...p, ...patch });
  const setSpec = (patch: Partial<RouletteSpec>) => setP({ ...p, roulette: { ...spec, ...patch } });
  const dataNames = st.layout.value.data.map((d) => d.name);
  const data = p.data || dataNames[0] || "";
  const dcols = data ? st.dataColumns(data) : [];
  const hand = spec.from === "hand";
  const items = hand ? parseItems(spec.items) : [];
  const close = () => { st.editorPanel.value = null; };
  const ok = hand ? items.length > 0 : Boolean(data && spec.column && (spec.weigh !== "sum" || spec.of));
  const finish = (): Panel => {
    const { note, ...rest } = p;
    const fromData = !hand && data;
    return {
      ...rest, ...(note?.trim() ? { note } : {}), title: p.title.trim() ? p.title : "ルーレット", lang: "sql", build: null, pick: null, script: "",
      data: fromData ? data : "", text: fromData ? rouletteSql(data, spec) : "", link: fromData ? (p.link === "none" ? "none" : "filter") : "filter",
      roulette: { ...spec, ...(hand ? { column: "", weigh: "" as RouletteWeigh, of: "" } : { items: "" }) },
    };
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>パネルの編集（ルーレット）</DialogTitle></DialogHeader>
        <div className="flex flex-col gap-1">
          <FieldRow label="題">
            <Input className="h-8" value={p.title} aria-label="題" placeholder="ルーレット" onChange={(e) => set({ title: e.target.value })} />
          </FieldRow>
          <FieldRow label="候補">
            <NativeSelect size="sm" value={spec.from} aria-label="候補の作り方" onChange={(e) => {
              const from = e.target.value as RouletteFrom;
              setP({ ...p, data: from === "data" ? data : "", roulette: { ...spec, from } });
            }}>
              {ROULETTE_FROMS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          {hand ? (
            <FieldRow label="" note={`1 行に 1 つ。「佐藤 *2」で当たりやすさ 2 倍（同じ名前は足す）。候補 ${items.length} 件`}>
              <Textarea rows={8} value={spec.items} aria-label="候補" placeholder={"佐藤\n鈴木\n田中 *2"} onChange={(e) => setSpec({ items: e.target.value })} />
            </FieldRow>
          ) : (
            <>
              {!dataNames.length ? <Notice tone="warn">データなし（ダッシュボードの「データ…」で追加すると、その列の値を候補に）</Notice> : null}
              <FieldRow label="データ" note="ほかのパネルで絞り込んだあとの値が候補">
                <NativeSelect size="sm" value={data} aria-label="データ" onChange={(e) => set({ data: e.target.value })}>
                  {dataNames.map((n) => <NativeSelectOption key={n} value={n}>データ「{n}」</NativeSelectOption>)}
                </NativeSelect>
              </FieldRow>
              <FieldRow label="列">
                <NativeSelect size="sm" value={spec.column} aria-label="候補の列" onChange={(e) => setSpec({ column: e.target.value })}>
                  <NativeSelectOption value="">列を選択</NativeSelectOption>
                  {(spec.column && !dcols.includes(spec.column) ? [spec.column, ...dcols] : dcols).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
                </NativeSelect>
              </FieldRow>
              <FieldRow label="重み" note="扇の大きさ（当たりやすさ）">
                <NativeSelect size="sm" value={spec.weigh} aria-label="重み" onChange={(e) => setSpec({ weigh: e.target.value as RouletteWeigh })}>
                  {ROULETTE_WEIGHS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
                </NativeSelect>
                {spec.weigh === "sum" ? (
                  <NativeSelect size="sm" value={spec.of} aria-label="合計する列" onChange={(e) => setSpec({ of: e.target.value })}>
                    <NativeSelectOption value="">合計する列を選択</NativeSelectOption>
                    {dcols.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
                  </NativeSelect>
                ) : null}
              </FieldRow>
              <FieldRow label="当たり">
                <Check checked={spec.link} label="当たりでほかのパネルを絞り込む" onChange={(link) => setSpec({ link })}>当たりでほかのパネルを絞り込む（連動）</Check>
              </FieldRow>
              <FieldRow label="ほかの選択で">
                <NativeSelect size="sm" value={p.link === "none" ? "none" : "filter"} aria-label="ほかの選択で" onChange={(e) => set({ link: e.target.value as LinkMode })}>
                  <NativeSelectOption value="filter">候補を絞り込む</NativeSelectOption>
                  <NativeSelectOption value="none">連動しない（すべての値が候補）</NativeSelectOption>
                </NativeSelect>
              </FieldRow>
            </>
          )}
          <FieldRow label={hand ? "当たり" : ""}>
            <Check checked={spec.drop} label="当たりを次から外す" onChange={(drop) => setSpec({ drop })}>当たりを次から外す（順番決め。この画面の中だけ）</Check>
          </FieldRow>
          <FieldRow label="回る時間">
            <NativeSelect size="sm" value={spec.speed} aria-label="回る時間" onChange={(e) => setSpec({ speed: e.target.value as RouletteSpec["speed"] })}>
              {ROULETTE_SPEEDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="説明" note="題の横の ⓘ で出す">
            <Textarea rows={2} value={p.note ?? ""} aria-label="説明" onChange={(e) => set({ note: e.target.value })} />
          </FieldRow>
          <Note className="pt-1">当たりは偏りのない乱数で先に決めてから回す。結果はこの画面の中だけ（ブラウザにもダッシュボードにも残さない）</Note>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>やめる</Button>
          <Button id="panelApply" disabled={!ok} onClick={() => { st.putPanel(finish()); close(); }}>反映</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

