// 増減の要因: 値の右クリックの「増減の要因を見る」の窓（FactorsDialog）と、表示の部品「増減の要因」（残したパネル）。
// 上から、1 行の説明・撮像の影響・内訳の変わり方が大きい列・滝グラフ（前の期間 → 値ごとの増減 → 今の期間）。行を押すと、その値の中の
// 要因へ（上のパンくずで戻る）。計算は factors.ts、期間・条件・名前は factors-state.ts。
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice } from "@/components/app";
import { COMPARE_HOWS, type CompareHow } from "../compare";
import { type Bridge, type BridgeRow, type FactorColumn, type FactorFixed, type FactorOpts, type FactorResult, bridge, dimId, dimOf, factorOpts, factorOptsOut, sentence, skipped, spansOf } from "../factors";
import * as fs from "../factors-state";
import type { Panel } from "../model";
import { DATE_PRESETS } from "../selector";
import * as st from "../state";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { Choose, Row, Words, columnOptions } from "./common";

const UP = "var(--s1)";
const DOWN = "var(--s2)";
const TOTAL = "color-mix(in srgb, var(--muted-foreground) 55%, transparent)";
/** 偶然の揺れの範囲の色の濃さ。 */
const PALE = 0.38;
const TIP_SCORE = "前の期間と現在の期間で、内訳の割合が入れ替わった分。全体が同じ割合で増減した場合は 0%。偶然の揺れの範囲の値は対象外（すべての値が揺れの範囲の場合は「揺れの範囲」）";
const TIP_IMAGES = "記録が 1 件以上ある画像の枚数で分解。画像が増えた分 = 画像の増減 × 1 枚あたり（前と現在の平均）、残りが 1 枚あたりの増えた分";

const signed = (v: number, text: string) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${text}`;

// ---- 滝グラフ --------------------------------------------------------------------------------------

interface BridgeProps {
  b: Bridge;
  o: FactorOpts;
  c: FactorColumn | null;
  names: fs.Names;
  onRow: (row: BridgeRow) => void;
}

function BridgeChart({ b, o, c, names, onRow }: BridgeProps) {
  const fmt = fs.amount(o);
  const at = (v: number) => `${Math.min(100, Math.max(0, ((v - b.lo) / (b.hi - b.lo)) * 100))}%`;
  const wide = (a: number, z: number) => `${Math.max(0, ((Math.min(b.hi, Math.max(a, z)) - Math.max(b.lo, Math.min(a, z))) / (b.hi - b.lo)) * 100)}%`;
  const label = (r: BridgeRow) => (r.kind === "before" ? "前の期間" : r.kind === "now" ? "現在の期間" : r.kind === "rest" ? `ほか ${r.count!.toLocaleString("ja-JP")} 種類` : names.value(c!.dim, r.v!.value));
  return (
    // 右の余白は棒の先の数の分
    <div className="factorBridge relative text-[13px]" role="table" aria-label="前の期間から現在の期間への増減">
      <div aria-hidden className="absolute inset-y-0 right-[var(--fr)] left-[var(--fl)] mr-16">
        {b.ticks.map((t) => <span key={t} className="absolute top-0 bottom-5 border-l border-border/70" style={{ left: at(t) }} />)}
        {b.ticks.map((t) => <span key={t} className="absolute bottom-0 -translate-x-1/2 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums" style={{ left: at(t) }}>{fmt(t, false)}</span>)}
      </div>
      <div className="relative pb-6">
        {b.rows.map((r, i) => {
          const total = r.kind === "before" || r.kind === "now";
          const diff = r.now - r.before;
          const color = total || !diff ? TOTAL : diff > 0 ? UP : DOWN;
          const strong = total || !r.chance;
          const name = label(r);
          const full = r.kind === "value" ? names.value(c!.dim, r.v!.value, true) : name;
          const words = total ? fmt(r.now).trim() : signed(diff, fmt(Math.abs(diff), false));
          const tip = total ? undefined : `${full}: ${fmt(r.before)}→ ${fmt(r.now)}（${words}）${r.chance ? "。偶然の揺れの範囲" : ""}。${r.kind === "rest" ? "押すとすべて表示" : "押すとこの中の要因を表示"}`;
          const body = (
            <>
              <span role="cell" className={cn("w-[var(--fl)] shrink-0 overflow-hidden pr-2 text-right text-ellipsis whitespace-nowrap", strong && "font-semibold")}>{name}</span>
              <span role="cell" className="relative mr-16 h-full min-w-0 flex-1">
                <span className="factorBar absolute top-1/2 h-4 -translate-y-1/2 rounded-[3px]" data-chance={r.chance || undefined}
                  style={{ left: at(Math.min(r.from, r.to)), width: wide(r.from, r.to), minWidth: total ? 0 : diff ? 3 : 1, background: color, opacity: strong ? 1 : PALE }} />
                {i < b.rows.length - 1 ? <span aria-hidden className="absolute top-[calc(50%+0.5rem)] h-[calc(100%-1rem)] border-l border-muted-foreground/50" style={{ left: at(r.to) }} /> : null}
                <span className={cn("absolute top-1/2 -translate-y-1/2 pl-1.5 whitespace-nowrap tabular-nums", strong && "font-semibold")} style={{ left: `max(${at(Math.max(r.from, r.to))}, 3px)` }}>{words}</span>
              </span>
              <span role="cell" className="factorPair w-[var(--fr)] shrink-0 overflow-hidden text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                {total ? "" : `${fmt(r.before, false)} → ${fmt(r.now, false)}`}
              </span>
            </>
          );
          const row = "flex h-7 w-full items-center text-left";
          return total ? <div key={r.kind} role="row" className={row}>{body}</div> : (
            <button key={r.kind === "rest" ? "\u0001rest" : String(r.v!.value)} type="button" role="row" title={tip} className={cn(row, "factorRow rounded-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring")} onClick={() => onRow(r)}>{body}</button>
          );
        })}
      </div>
    </div>
  );
}

// ---- 列の一覧 --------------------------------------------------------------------------------------

/** 一覧に出す列の数（少なくとも・多くて）。 */
const LEAST = 5;
const MOST = 8;

function ColumnList({ p, r, o, names, onPick }: { p: Panel; r: FactorResult; o: FactorOpts; names: fs.Names; onPick: (id: string) => void }) {
  const best = Math.max(0.1, ...r.columns.map((c) => c.score ?? 0));
  // 変わった列（少なくとも 5 つ、多くて 8 つ）と、今出している列。ほかは下の「他の列で分ける」に
  const top = Math.min(MOST, Math.max(LEAST, r.columns.filter((c) => c.score === null || c.score > 0).length));
  const listed = r.columns.filter((c, i) => i < top || c.id === r.shown?.id);
  const rest = r.columns.filter((c) => !listed.includes(c));
  const columns = st.dataColumns(p.data);
  const time = o.time || st.timeColumnOf(p.data);
  // 自動では分けない列（種類が多い・ID など）も、選べば分けられる
  const more = columns.filter((c) => !/^SHAPE$/i.test(c) && c !== time && c !== o.of && !r.columns.some((x) => x.id === c));
  const kinds = st.dataKinds(p.data);
  const rank = (c: string) => (skipped(c, kinds[c]) ? 1 : 0);
  return (
    <div className="factorColumns flex min-w-0 flex-col gap-0.5">
      <div className="px-2 pb-1 text-xs text-muted-foreground" title={TIP_SCORE}>{r.columns.some((c) => c.score !== null) ? "内訳の変化が大きい列" : "分ける列"}</div>
      {listed.map((c) => {
        const on = c.id === r.shown?.id;
        const name = names.column(c.dim);
        return (
          <button key={c.id} type="button" aria-pressed={on} title={`${c.dim.column}: ${c.values.length} 種類。${TIP_SCORE}`} onClick={() => onPick(c.id)}
            className={cn("factorColumn flex h-8 items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring", on && "bg-accent font-semibold")}>
            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{name}</span>
            {c.score ? (
              <>
                <span className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${(c.score / best) * 100}%`, background: on ? "var(--primary)" : TOTAL }} /></span>
                <span className="w-9 shrink-0 text-right text-xs tabular-nums">{Math.round(c.score * 100)}%</span>
              </>
            ) : c.score === 0 ? <span className="shrink-0 text-xs font-normal text-muted-foreground">揺れの範囲</span> : null}
          </button>
        );
      })}
      {!listed.length ? <Note className="px-2">自動で分けられる列なし</Note> : null}
      {rest.length || more.length ? (
        <NativeSelect size="sm" className="mt-1 w-full" value="" aria-label="他の列で分ける" onChange={(e) => { if (e.target.value) onPick(e.target.value); }}>
          <NativeSelectOption value="">他の列で分ける…</NativeSelectOption>
          {rest.map((c) => <NativeSelectOption key={c.id} value={c.id}>{names.column(c.dim)}</NativeSelectOption>)}
          {[...more].sort((a, b) => rank(a) - rank(b)).map((c) => <NativeSelectOption key={c} value={c}>{names.column({ column: c })}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
    </div>
  );
}

// ---- 中身 ------------------------------------------------------------------------------------------

interface PaneProps {
  p: Panel;
  opts: FactorOpts;
  onChange: (opts: FactorOpts) => void;
  /** 窓・パネルの名前（読む期間を足す・外す目印）。 */
  id: string;
}

/** 計算の答え（条件が変わったら計算し直す。その間は前の答えのまま）。 */
function useFactors(p: Panel, opts: FactorOpts, id: string) {
  const data = st.dataResults.value[p.data];
  void st.results.value; // 選択・地図の範囲で問い直したとき
  const state = data?.state;
  const place = fs.waitsPlaces(p.data);
  const [got, setGot] = useState<{ key: string; opts: FactorOpts; given: fs.Given; result: FactorResult | null; error: string } | null>(null);
  const spans = spansOf(opts, st.period.value);
  const days = spans && !opts.time ? JSON.stringify([spans.now, spans.before]) : "";
  // 比べる期間をまだ読んでいなければ読む（画像カタログなど、期間の中だけ読むデータ）
  useEffect(() => { st.needDays(id, days ? { data: p.data, ranges: JSON.parse(days) } : null); }, [id, p.data, days]);
  useEffect(() => () => st.needDays(id, null), [id]);
  useEffect(() => { if (state === "done") fs.loadPlaces(p.data); }, [p.data, state]);
  const given = state === "done" && !place ? fs.givenOf(p, opts) : null;
  const key = given && typeof given !== "string" ? given.key : "";
  const now = useRef({ given, opts });
  now.current = { given, opts };
  useEffect(() => {
    if (!key) return;
    const timer = window.setTimeout(() => {
      const { given: g, opts: o } = now.current;
      if (!g || typeof g === "string") return;
      try {
        setGot({ key, opts: o, given: g, result: fs.factorResult(g), error: "" });
      } catch (e) {
        setGot({ key, opts: o, given: g, result: null, error: (e as Error).message });
      }
    }, 20);
    return () => window.clearTimeout(timer);
  }, [key]);
  const why = typeof given === "string" ? given : state === "error" || state === "many" ? `データ「${p.data}」: ${data!.error ?? "読み込みに失敗"}` : "";
  return { got, why, busy: !why && (state !== "done" || got?.key !== key), cut: Boolean(data?.cut) };
}

export function FactorsPane({ p, opts, onChange, id }: PaneProps) {
  const { got, why, busy, cut } = useFactors(p, opts, id);
  const [all, setAll] = useState(false);
  const r = got?.result ?? null;
  const o = got?.opts ?? opts;
  const shownKey = `${r?.shown?.id ?? ""}|${o.path.length}`;
  useEffect(() => setAll(false), [shownKey]);
  const b = useMemo(() => (r ? bridge(r, r.shown, all ? 0 : undefined) : null), [r, all]);
  const names = fs.namesOf(p.data);
  if (why) return <Notice tone="bad">{why}</Notice>;
  if (!got) return <div className="flex h-full min-h-40"><div className="m-auto"><Spinner /></div></div>;
  const note = fs.spanNote(got.given.spans);
  const crumb = (path: FactorFixed[]) => onChange({ ...opts, path, column: "" });
  const back = <Crumbs o={o} r={r} names={names} onBack={crumb} />;
  if (!r || !b) return <div className="flex flex-col gap-2"><Notice tone="bad">{got.error}</Notice><div>{back}</div></div>;
  const words = fs.wordsOf(o, r, names);
  const fmt = words.fmt;
  const open = (row: BridgeRow) => {
    if (row.kind === "rest") return setAll(true);
    const d = r.shown!.dim;
    onChange({ ...opts, path: [...o.path, { column: d.column, values: [row.v!.value], ...(d.bin ? { bin: d.bin } : {}), ...(d.head ? { head: true } : {}) }].slice(0, 8), column: "" });
  };
  const num = fs.amount(o);
  const im = r.images;
  const what = o.measure === "sum" ? words.name : "記録";
  const grew = (v: number) => (v < 0 ? "減った分" : "増えた分");
  return (
    <div className={cn("factors @container flex min-h-0 flex-col gap-3 transition-opacity", busy && "opacity-60")} aria-busy={busy}>
      <p className="factorSentence text-[15px] leading-relaxed text-pretty">{sentence(r, words).map((x, i) => (x.bold ? <b key={i} className="font-semibold">{x.text}</b> : <Fragment key={i}>{x.text}</Fragment>))}</p>
      {im && im.before && im.now ? (
        <div className="factorImages flex flex-wrap gap-x-5 gap-y-0.5 rounded-md bg-muted px-3 py-2 text-[13px]" title={TIP_IMAGES}>
          <span>撮像の影響:</span>
          <span>画像が{grew(im.images)} <b className="font-semibold">{signed(im.images, fmt(Math.abs(im.images)).trim())}</b>（{im.before.toLocaleString("ja-JP")} → {im.now.toLocaleString("ja-JP")} 枚）</span>
          <span>画像 1 枚あたりの{what}が{grew(im.rate)} <b className="font-semibold">{signed(im.rate, fmt(Math.abs(im.rate)).trim())}</b>
            （{num(r.before / im.before, false)} → {num(r.now / im.now).trim()}）</span>
        </div>
      ) : null}
      <div className="grid min-h-0 grid-cols-1 gap-x-5 gap-y-3 @2xl:grid-cols-[minmax(12rem,15.5rem)_minmax(0,1fr)]">
        <div className="order-2 @2xl:order-1"><ColumnList p={p} r={r} o={o} names={names} onPick={(column) => onChange({ ...opts, column })} /></div>
        <div className="order-1 flex min-w-0 flex-col gap-1.5 [--fl:7rem] [--fr:0rem] @lg:[--fl:8.5rem] @lg:[--fr:6.5rem] @2xl:order-2">
          <div className="flex items-baseline gap-2 text-[13px] text-muted-foreground">
            <div className="min-w-0 flex-1">{back}</div>
            <span className="hidden shrink-0 text-xs @lg:inline">前 → 現在</span>
          </div>
          <BridgeChart b={b} o={o} c={r.shown} names={names} onRow={open} />
          <div className="factorLegend flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
            <Swatch color={UP}>増えた</Swatch><Swatch color={DOWN}>減った</Swatch>
            <span title="増減が 2√(前 + 現在) より小さい（件数が偶然に揺れる幅。合計は値の大きさも考慮）">薄い色は、偶然の揺れの範囲</span>
            {b.lo > 0 ? <span className="factorCut">横軸は {fmt(b.lo)}から</span> : null}
            {all ? <Button variant="outline" size="xs" onClick={() => setAll(false)}>主な値のみ</Button> : null}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="outline" size="xs" onClick={() => fs.showFactorRecords(got.given, words.name)}>現在の期間の元の記録を表示</Button>
        {note ? <Note className="factorNote">{note}</Note> : null}
        {cut ? <Note>データ「{p.data}」は行数の上限までの一部のみ</Note> : null}
      </div>
    </div>
  );
}

function Swatch({ color, children }: { color: string; children: ReactNode }) {
  return <span className="inline-flex items-center gap-1"><i className="inline-block size-2.5 rounded-[2px]" style={{ background: color }} />{children}</span>;
}

/** パンくず（すべて ▸ 千葉港 ▸ 種別ごと）。 */
function Crumbs({ o, r, names, onBack }: { o: FactorOpts; r: FactorResult | null; names: fs.Names; onBack: (path: FactorFixed[]) => void }) {
  const link = "rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <nav aria-label="たどった階層" className="factorCrumbs flex flex-wrap items-center gap-x-1">
      {o.path.length ? <button type="button" className={cn(link, "text-primary")} onClick={() => onBack([])}>すべて</button> : <span>すべて</span>}
      {o.path.map((f, i) => {
        const name = f.values.map((v) => names.value(f, v)).join("・");
        return (
          <Fragment key={i}>
            <ChevronRightIcon className="size-3" aria-hidden />
            {i < o.path.length - 1 ? <button type="button" className={cn(link, "text-primary")} onClick={() => onBack(o.path.slice(0, i + 1))}>{name}</button> : <span className="text-foreground">{name}</span>}
          </Fragment>
        );
      })}
      {r?.shown ? <><ChevronRightIcon className="size-3" aria-hidden /><b className="font-semibold text-foreground">{names.column(r.shown.dim)}ごと</b><span>（行を押すと、その中の要因を表示）</span></> : null}
    </nav>
  );
}

/** 比べる期間の言葉と、比べる相手。 */
function SpanLine({ opts, onChange }: { opts: FactorOpts; onChange: (o: FactorOpts) => void }) {
  const s = spansOf(opts, st.period.value);
  return (
    <span className="factorSpan flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
      <span>{s ? fs.spanText(opts, s) : "期間なし"}</span>
      <HowSelect value={opts.how} onChange={(how) => onChange({ ...opts, how })} />
    </span>
  );
}
const HowSelect = ({ value, onChange }: { value: CompareHow; onChange: (v: CompareHow) => void }) => (
  <NativeSelect size="sm" value={value} aria-label="比較の対象" onChange={(e) => onChange(e.target.value as CompareHow)}>
    {COMPARE_HOWS.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}と比較</NativeSelectOption>)}
  </NativeSelect>
);

// ---- 窓 --------------------------------------------------------------------------------------------

export function FactorsDialog() {
  const v = fs.opened.value;
  // 開いている間にデータがなくなった（元に戻す・別のダッシュボード）: 閉じる
  const gone = Boolean(v && !st.layout.value.data.some((d) => d.name === v.p.data));
  useEffect(() => { if (gone) fs.opened.value = null; }, [gone]);
  if (!v || gone) return null;
  const close = () => { fs.opened.value = null; };
  const set = (opts: FactorOpts) => { fs.opened.value = { ...v, opts }; };
  const names = fs.namesOf(v.p.data);
  const can = st.canEdit.value;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="dashFactors flex max-h-[90vh] flex-col gap-3 overflow-auto sm:max-w-5xl" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}>
        <DialogHeader className="gap-1 pr-8">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <DialogTitle>増減の要因</DialogTitle>
            <DialogDescription asChild><div><SpanLine opts={v.opts} onChange={set} /></div></DialogDescription>
            <Button variant="outline" size="sm" className="factorKeep ml-auto" disabled={!can} title={can ? "表示中の列と階層のまま、ダッシュボードのパネルとして追加" : "自分のダッシュボードでのみ可能（「複製」した後に追加可能）"}
              onClick={() => { fs.keepFactors(v.p, v.opts, `${fs.subject(v.opts, names)}の増減の要因`); close(); }}>パネルとして残す</Button>
          </div>
        </DialogHeader>
        <FactorsPane p={v.p} opts={v.opts} onChange={set} id="窓" />
      </DialogContent>
    </Dialog>
  );
}

// ---- 残したパネル ------------------------------------------------------------------------------------

export function FactorsView({ p, opts: raw }: ViewProps) {
  const saved = useMemo(() => factorOpts(raw), [raw]);
  // 見ている間の列・段（決め方は「編集…」で。決め方が変わったら、そこから）
  const [now, setNow] = useState(saved);
  useEffect(() => setNow(saved), [saved]);
  if (!p.data) {
    const data = st.layout.value.data.map((d) => d.name);
    const can = st.editing.value && st.canEdit.value;
    return (
      <div className="flex h-full">
        <div className="m-auto flex max-w-md flex-col items-center gap-2 px-2 text-center">
          <Note>増減を表示するデータなし{can ? (data.length ? "。使用するデータを選択" : "。先に上の「データ…」でデータを追加") : "（「編集」の「パネルの編集」で、元のデータを選択）"}</Note>
          {can ? <div className="flex flex-wrap justify-center gap-1">{data.map((n) => <Button key={n} variant="outline" size="xs" className="pickData" onClick={() => st.putPanel({ ...p, data: n, build: null, text: "" })}>データ「{n}」</Button>)}</div> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <SpanLine opts={now} onChange={setNow} />
      <FactorsPane p={p} opts={now} onChange={setNow} id={p.id} />
    </div>
  );
}

export function FactorsFields({ p, opts: raw, setOpts, columns }: ViewFieldsProps) {
  const id = useId();
  const o = factorOpts(raw);
  const set = (patch: Partial<FactorOpts>) => setOpts(factorOptsOut({ ...o, ...patch }));
  const kinds = st.dataKinds(p.data);
  const names = fs.namesOf(p.data);
  const label = (c: string) => { const n = names.column({ column: c }); return n === c ? c : `${n}（${c}）`; };
  const numbers = columns.filter((c) => kinds[c] === "number");
  const time = o.time || st.timeColumnOf(p.data);
  const dims: [string, string][] = [...columnOptions(columns).filter(([c]) => c !== time).map(([c]): [string, string] => [c, label(c)]), ...(time ? [[`${time}@weekday`, "曜日"] as [string, string]] : [])];
  const chosen = o.column ? dimOf(o.column, columns) : null;
  if (chosen && !dims.some(([k]) => k === dimId(chosen))) dims.unshift([dimId(chosen), names.column(chosen)]);
  const fixed = [...o.where, ...o.path];
  return (
    <>
      <Row label="集計する値">
        <Choose label="集計する値" value={o.measure === "sum" ? o.of : ""} none="件数" options={numbers.map((c) => [c, `${label(c)}の合計`])}
          onChange={(of) => set({ measure: of ? "sum" : "count", of, name: "", unit: of ? "" : "件" })} />
      </Row>
      <Row label="期間">
        <Choose label="現在の期間" value={o.span} none="上の欄の期間（未指定の場合は直近 30 日）" onChange={(span) => set({ span })}
          options={[...DATE_PRESETS, ...(o.span.includes("~") ? [[o.span, o.span.replace("~", "〜")] as [string, string]] : [])]} />
        <HowSelect value={o.how} onChange={(how) => set({ how })} />
      </Row>
      <Row label="分ける列" note="自動は、内訳の変化が最も大きい列">
        <Choose label="分ける列" value={o.column} none="自動" options={dims} onChange={(column) => set({ column })} />
      </Row>
      <Row label="名前と単位">
        <Words label="名前" value={o.name} width="w-40" onChange={(name) => set({ name: name.trim() })} />
        <Words label="単位" value={o.unit} width="w-16" onChange={(unit) => set({ unit: unit.trim() })} />
      </Row>
      {fixed.length ? (
        <Row label="条件">
          <span id={id} className="min-w-0 text-xs">{fixed.map((f) => `${names.column(f)} = ${f.values.map((v) => names.value(f, v, true)).join("・")}`).join("、")}</span>
          <Button variant="outline" size="xs" aria-describedby={id} onClick={() => set({ where: [], path: [] })}>条件を解除</Button>
        </Row>
      ) : null}
    </>
  );
}

