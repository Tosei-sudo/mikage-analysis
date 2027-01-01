// MIKAGE の観測記録の見方のパネル: 動静表（行 = 個体（分類でまとめる）、列 = 日・週・月、ますに在・消失・不在・不可）と
// 個体・分類のカード（諸元・全長・活動・最後の確認（いつ・どこ・どの画像）・件数の推移）。どちらも押すとその記録を選ぶ。
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { computed } from "@preact/signals-react";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { Answer } from "../ui/sql/state";
import { status } from "../core/esri";
import { timeText } from "../core/zone";
import type { Panel } from "./model";
import {
  type Card, type CardBy, type ObsCols, type ObsRow, type ObsState, type PresenceCell, type PresenceUnit, type Specs, PRESENCE_UNITS, STATE_LOOK, activityOrder, agoText,
  cardsOf, obsColumns, obsRows, presenceOf, presentColor, specsList, stateWord,
} from "./obs";
import { kindOf, pathOf } from "./trees";
import { periodRange } from "./period";
import * as masters from "./masters";
import * as st from "./state";

/** 期間（上の欄の期間。なしは記録の最初から最後まで）。 */
export function rangeNow(): [string, string] | undefined {
  const v = st.period.value;
  if (!v || v === "all") return undefined;
  return periodRange(v);
}

/** 押した個体・ます・分け方の記録を選ぶ（同じものをもう一度押すと外す。Ctrl・Shift で足す）。 */
export function pickRows(p: Panel, r: st.PanelResult | undefined, rows: number[], label: string, add: boolean): void {
  const own = st.selections.peek().find((x) => x.panel === p.id);
  if (!add && own && own.label === label && rows.length && rows.every((i) => r?.marked?.has(i))) st.clearSelection(p.id);
  else if (!rows.length) status("該当する記録なし", "warn");
  else st.selectRowsAs(p, rows, label, add);
}

/** 個体 ID → 個体名（分類の既知の個体）。 */
export function memberNames(): Map<string, string> {
  return new Map((masters.taxonomy.value?.members ?? []).map((m) => [m.id, m.name]));
}

/** 観測記録の列と記録（列が足りなければ理由）。 */
export function useObs(p: Panel, a: Answer): { cols: ObsCols; list: ObsRow[]; problem: string } {
  const tax = masters.taxonomy.value;
  const names = useMemo(() => memberNames(), [tax]);
  return useMemo(() => {
    const cols = obsColumns(a.columns, p.obs ?? {});
    if (!cols.present && !cols.unseen) return { cols, list: [], problem: "在不在（PRESENT）の列なし。観測記録のデータの指定が必要（「データ…」）" };
    if (!cols.member && !cols.object && !cols.name) return { cols, list: [], problem: "個体・対象物の列（MEMBER_ID・OBJECT_ID・OBJECT_NAME）なし" };
    return { cols, list: obsRows(a.columns, a.rows, cols, names), problem: "" };
  }, [a, p.obs, names]);
}

/** 不可の斜線（MIKAGE の流れの帯と同じ灰色の斜線）。 */
const HATCH = `repeating-linear-gradient(135deg, ${STATE_LOOK.不可.hatch} 0 1px, transparent 1px 4px)`;

/** 答えの中の活動と、在の記録の数（答えごとに 1 度だけ数える）。 */
const counted = new WeakMap<Answer, { cols: string; acts: [string, number][] }>();
function activitiesIn(p: Panel, a: Answer): [string, number][] {
  const cols = obsColumns(a.columns, p.obs ?? {});
  const key = JSON.stringify(cols);
  const had = counted.get(a);
  if (had?.cols === key) return had.acts;
  const counts = new Map<string, number>();
  for (const o of obsRows(a.columns, a.rows, cols)) if (o.activity) counts.set(o.activity, (counts.get(o.activity) ?? 0) + 1);
  const acts = [...counts];
  counted.set(a, { cols: key, acts });
  return acts;
}

/** 在を活動の色で出すパネル（動静表・カード・対象物の流れ）。 */
const byActivity = (p: Panel) => p.kind === "presence" || p.kind === "card" || (p.kind === "view" && p.view?.part === "obs_flow");
/** ダッシュボードの活動の色の並び（どのパネルも同じ色。選択で絞り込む前の答えから決めるので、選んでも変わらない）。 */
const boardActivities = computed(() => JSON.stringify(activityOrder(st.layout.value.panels.filter(byActivity).flatMap((p) => {
  const r = st.results.value[p.id];
  const all = r?.base ?? r?.answer;
  return all ? activitiesIn(p, all) : [];
}))));

/** 活動の色の並び（ダッシュボードで共通）。まだ置いていないパネルだけにある活動は、ほかの活動の色を変えないよう後ろに足す。all: 選択で絞り込む前の答え。 */
export function useActivityOrder(p: Panel, all: Answer | undefined): string[] {
  const board = boardActivities.value;
  const own = all ? activitiesIn(p, all) : undefined;
  return useMemo(() => {
    const order = JSON.parse(board) as string[];
    return [...order, ...activityOrder(own ?? []).filter((x) => !order.includes(x))];
  }, [board, own]);
}

/** ます・印の見た目（在は活動の色）。 */
export function stateStyle(state: ObsState, activity: string, order: string[]): React.CSSProperties {
  if (state === "在") return { background: presentColor(activity, order), borderColor: "transparent" };
  const look = STATE_LOOK[state];
  return { backgroundColor: look.fill, borderColor: look.edge, ...(look.hatch ? { backgroundImage: HATCH } : {}) };
}

// ---- 動静表 ---------------------------------------------------------------------------------------------

export function PresenceBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const { list, problem } = useObs(p, a);
  const colors = useActivityOrder(p, r?.base ?? a);
  const [unit, setUnit] = useState<PresenceUnit | null>(null);
  const u = unit ?? p.obs?.unit ?? "day";
  const range = rangeNow();
  const tax = masters.taxonomy.value;
  const order = useMemo(() => {
    const m = new Map((tax?.classes ?? []).map((c) => [kindOf(c.path), c.order]));
    // 分類体系の並び（道の深いほうから見つかった並び。なければ後ろ）
    return (kind: string) => {
      const path = pathOf(kind);
      for (let i = path.length; i > 0; i--) {
        const o = m.get(kindOf(path.slice(0, i)));
        if (o !== undefined) return o;
      }
      return Number.MAX_SAFE_INTEGER;
    };
  }, [tax]);
  const board = useMemo(() => presenceOf(list, { unit: u, range, kindOrder: order }), [list, u, range?.[0], range?.[1], order]);
  // はじめは新しい方（右の端）を見せる（ますの幅・期間が変わったときも）
  const box = useRef<HTMLDivElement>(null);
  const span = `${u}|${board.buckets[0]?.start ?? ""}|${board.buckets[board.buckets.length - 1]?.start ?? ""}`;
  useLayoutEffect(() => {
    if (box.current) box.current.scrollLeft = box.current.scrollWidth;
  }, [span]);
  if (problem) return <Note className="m-auto text-center">{problem}</Note>;
  const marked = r?.marked;
  const pick = (rows: number[], label: string, e: React.MouseEvent) => pickRows(p, r, rows, label, e.ctrlKey || e.metaKey || e.shiftKey);
  const people = board.groups.reduce((n, g) => n + g.rows.length, 0);
  const heads: { label: string; span: number }[] = [];
  for (const b of board.buckets) {
    if (b.head || !heads.length) heads.push({ label: b.head, span: 1 });
    else heads[heads.length - 1].span++;
  }
  const w = u === "day" ? 18 : u === "week" ? 34 : 30;
  return (
    <div className="presence flex h-full min-h-0 flex-col gap-1">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <ToggleGroup type="single" size="sm" variant="outline" value={u} onValueChange={(v) => { if (v) setUnit(v as PresenceUnit); }} aria-label="マスの幅">
          {PRESENCE_UNITS.map(([k, label]) => <ToggleGroupItem key={k} value={k} className="h-6 px-2 text-xs">{label}</ToggleGroupItem>)}
        </ToggleGroup>
        <PresenceLegend activities={board.activities} order={colors} />
      </div>
      {!people ? <Note className="m-auto text-center">{p.empty || "期間内に観測記録なし"}</Note> : (
        <div ref={box} className="min-h-0 flex-1 overflow-auto rounded border">
          <table className="presenceTable border-separate border-spacing-0 text-xs" aria-label={p.title || "動静表"}>
            <thead className="sticky top-0 z-20 bg-background">
              <tr>
                <th rowSpan={2} className="sticky left-0 z-30 min-w-36 border-r border-b bg-background px-2 text-left font-medium text-muted-foreground">個体</th>
                {heads.map((h, i) => <th key={i} colSpan={h.span} className="border-b border-l px-1 text-left font-medium whitespace-nowrap text-muted-foreground">{h.label}</th>)}
              </tr>
              <tr>
                {board.buckets.map((b) => (
                  <th key={b.start} title={b.title} style={{ minWidth: w, maxWidth: w }}
                    className={cn("border-b px-0 text-center font-normal tabular-nums text-muted-foreground", b.weekend && "bg-muted/60", b.today && "bg-primary/10 font-semibold text-foreground")}>{b.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {board.groups.map((g) => [
                <tr key={`g:${g.kind}`} className="presenceGroup">
                  <th className="sticky left-0 z-10 max-w-56 overflow-hidden border-r bg-muted px-2 py-0.5 text-left font-semibold text-ellipsis whitespace-nowrap" title={g.kind}>
                    {g.kind || "（分類なし）"}<span className="ml-1 font-normal text-muted-foreground">{g.rows.length}</span>
                  </th>
                  <td colSpan={board.buckets.length} className="bg-muted" />
                </tr>,
                ...g.rows.map((row) => {
                  const on = marked ? row.rows.some((i) => marked.has(i)) : false;
                  return (
                    <tr key={`r:${row.who}`} data-who={row.who}>
                      <th className="sticky left-0 z-10 max-w-56 border-r bg-background p-0 text-left font-normal">
                        <button type="button" className={cn("presenceName block w-full overflow-hidden px-2 py-0.5 text-left text-ellipsis whitespace-nowrap hover:bg-accent", on && "font-semibold")}
                          title={`${row.name}（${row.who}）`} onClick={(e) => pick(row.rows, row.name, e)}>{row.name}</button>
                      </th>
                      {row.cells.map((c, k) => (
                        <td key={k} className={cn("p-[1px]", board.buckets[k].weekend && "bg-muted/40", board.buckets[k].today && "bg-primary/10")}>
                          {c ? <PresenceCellButton c={c} title={`${row.name}  ${board.buckets[k].title}\n${c.lines.join("\n")}`} order={colors}
                            on={marked ? c.rows.some((i) => marked.has(i)) : false} onPick={(e) => pick(c.rows, `${row.name} ${board.buckets[k].title}`, e)} /> : null}
                        </td>
                      ))}
                    </tr>
                  );
                }),
              ])}
            </tbody>
          </table>
        </div>
      )}
      {board.cutBuckets || board.cutRows ? (
        <Note className="shrink-0">
          {[board.cutBuckets ? `古い ${board.cutBuckets} ${PRESENCE_UNITS.find(([k]) => k === u)![1]}は省略（期間の短縮か、マスの幅の拡大が必要）` : "",
            board.cutRows ? `最後の記録が古い ${board.cutRows} 個体は省略` : ""].filter(Boolean).join("。")}
        </Note>
      ) : null}
    </div>
  );
}

function PresenceCellButton({ c, title, order, on, onPick }: { c: PresenceCell; title: string; order: string[]; on: boolean; onPick: (e: React.MouseEvent) => void }) {
  return (
    <button type="button" data-state={c.state} title={title} aria-label={title.split("\n")[0] + ` ${c.state === "在" ? c.activity || "在" : c.state}`}
      className={cn("presenceCell block h-4 w-full rounded-[3px] border-[1.5px]", on && "ring-2 ring-foreground ring-offset-1")}
      style={stateStyle(c.state, c.activity, order)} onClick={onPick} />
  );
}

function PresenceLegend({ activities, order }: { activities: string[]; order: string[] }) {
  const swatch = (s: React.CSSProperties) => <span className="inline-block h-3 w-4 rounded-[3px] border-[1.5px]" style={s} />;
  const acts = activities.length ? order.filter((x) => activities.includes(x)).slice(0, 6) : [""];
  return (
    <div className="presenceLegend flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
      {acts.map((x) => <span key={x || "在"} className="inline-flex items-center gap-1">{swatch(stateStyle("在", x, order))}{x || "在"}</span>)}
      {activities.length > 6 ? <span>ほか {activities.length - 6}</span> : null}
      {(["消失", "不在", "不可"] as const).map((s) => <span key={s} className="inline-flex items-center gap-1">{swatch(stateStyle(s, "", []))}{s}</span>)}
    </div>
  );
}

// ---- 個体・分類のカード ---------------------------------------------------------------------------------

/** 分類の諸元（道の深いほうから）。 */
function classSpecs(kind: string): Specs[] {
  const tax = masters.taxonomy.value;
  if (!tax) return [];
  const by = new Map(tax.classes.map((c) => [kindOf(c.path), c]));
  const path = pathOf(kind);
  const out: Specs[] = [];
  for (let i = path.length; i > 0; i--) {
    const c = by.get(kindOf(path.slice(0, i)));
    if (c) out.push({ specs: c.specs ?? {}, length: c.length ?? null });
  }
  return out;
}

/** カードの諸元（個体: 個体の値 → 分類の値。分類: 分類の値）。 */
function specsOfCard(c: Card): [string, string][] {
  const m = c.by === "member" ? masters.taxonomy.value?.members.find((x) => x.id === c.key) : undefined;
  return specsList(m ? { specs: m.specs ?? {}, length: m.length ?? null } : null, classSpecs(c.kind));
}

const POINT = /^\s*POINT\s*(?:Z|M|ZM)?\s*\(\s*(-?[\d.]+)\s+(-?[\d.]+)/i;

/** 記録の場所の言葉（地名の列 → 地名の OBJECTID を地名に → 形状の緯度経度）。 */
export function placeOf(a: Answer, cols: ObsCols, row: number): string {
  const r = a.rows[row];
  const at = (c: string) => (c ? a.columns.indexOf(c) : -1);
  const v = (c: string) => { const i = at(c); return i >= 0 && r[i] !== null && r[i] !== undefined ? String(r[i]).trim() : ""; };
  if (v(cols.place)) return v(cols.place);
  const oid = v(cols.areaOid);
  if (oid) {
    const area = masters.areas.value?.areas.find((x) => String(x.oid) === oid);
    if (area) return area.name;
  }
  const m = POINT.exec(v(cols.shape));
  return m ? `${Number(m[2]).toFixed(4)}, ${Number(m[1]).toFixed(4)}` : "";
}

export function imageOf(a: Answer, cols: ObsCols, row: number): string {
  const r = a.rows[row];
  const v = (c: string) => { const i = c ? a.columns.indexOf(c) : -1; return i >= 0 && r[i] !== null && r[i] !== undefined ? String(r[i]).trim() : ""; };
  return [v(cols.image), v(cols.satellite)].filter(Boolean).join("・");
}

export function CardBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const { cols, list, problem } = useObs(p, a);
  const colors = useActivityOrder(p, r?.base ?? a);
  const by: CardBy = p.obs?.by ?? "member";
  const range = rangeNow();
  const tax = masters.taxonomy.value;
  const members = useMemo(() => new Map((tax?.members ?? []).map((m) => [m.id, m.name])), [tax]);
  const { cards, cut } = useMemo(() => cardsOf(list, by, { range, members }), [list, by, range?.[0], range?.[1], members]);
  if (problem) return <Note className="m-auto text-center">{problem}</Note>;
  if (!cards.length) return <Note className="m-auto text-center">{p.empty || "期間内に観測記録なし"}</Note>;
  const marked = r?.marked;
  const pick = (c: Card, e: React.MouseEvent) => pickRows(p, r, c.rows, c.title, e.ctrlKey || e.metaKey || e.shiftKey);
  const one = cards.length === 1;
  return (
    <div className="obsCards flex h-full min-h-0 flex-col gap-1">
      <div className={cn("min-h-0 flex-1 overflow-auto", one ? "" : "grid content-start gap-2 [grid-template-columns:repeat(auto-fill,minmax(15rem,1fr))]")}>
        {cards.map((c) => <ObsCard key={c.key} c={c} a={a} cols={cols} colors={colors} big={one} on={marked ? c.rows.some((i) => marked.has(i)) : false} onPick={(e) => pick(c, e)} />)}
      </div>
      {cut ? <Note className="shrink-0">最後の確認が古い {cut} 件は省略（条件での絞り込みが必要）</Note> : null}
    </div>
  );
}

function ObsCard({ c, a, cols, colors, big, on, onPick }: { c: Card; a: Answer; cols: ObsCols; colors: string[]; big: boolean; on: boolean; onPick: (e: React.MouseEvent) => void }) {
  const specs = specsOfCard(c);
  const seen = c.lastSeen;
  const last = c.last;
  return (
    <button type="button" data-key={c.key} onClick={onPick}
      className={cn("obsCard flex w-full flex-col gap-1.5 rounded-lg border bg-card p-3 text-left text-xs hover:bg-accent/40", on && "ring-2 ring-foreground", big && "h-full")}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className={cn("overflow-hidden font-semibold text-ellipsis whitespace-nowrap", big ? "text-base" : "text-sm")}>{c.title}</div>
          {c.sub ? <div className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{c.sub}</div> : null}
        </div>
        {last ? (
          <span className="cardState inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5">
            <span className="inline-block size-2.5 rounded-[3px] border-[1.5px]" style={stateStyle(last.state, last.activity, colors)} />{stateWord(last)}
          </span>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
        <dt className="text-muted-foreground">最後の確認</dt>
        <dd className="cardSeen">{seen && seen.t !== null ? `${timeText(seen.t)}（${agoText(seen.t)}）` : "期間内になし"}</dd>
        {seen ? (
          <>
            {placeOf(a, cols, seen.row) ? <><dt className="text-muted-foreground">場所</dt><dd className="overflow-hidden text-ellipsis whitespace-nowrap">{placeOf(a, cols, seen.row)}</dd></> : null}
            {imageOf(a, cols, seen.row) ? <><dt className="text-muted-foreground">画像</dt><dd className="overflow-hidden break-all text-ellipsis whitespace-nowrap" title={imageOf(a, cols, seen.row)}>{imageOf(a, cols, seen.row)}</dd></> : null}
          </>
        ) : null}
        <dt className="text-muted-foreground">記録</dt>
        <dd>{c.by === "kind" ? `個体 ${c.members}・` : ""}{c.records.toLocaleString("ja-JP")} 件</dd>
        {c.activities.length ? (
          <>
            <dt className="text-muted-foreground">活動</dt>
            <dd className="flex flex-wrap gap-x-2">{c.activities.slice(0, big ? 8 : 3).map(([x, n]) => (
              <span key={x} className="inline-flex items-center gap-1"><span className="inline-block size-2 rounded-full" style={{ background: presentColor(x, colors) }} />{x} {n}</span>
            ))}</dd>
          </>
        ) : null}
      </dl>
      {specs.length ? (
        <dl className="cardSpecs grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 border-t pt-1.5">
          {specs.slice(0, big ? 20 : 4).map(([k, v]) => <Fragment key={k}><dt className="text-muted-foreground">{k}</dt><dd className="overflow-hidden text-ellipsis whitespace-nowrap">{v}</dd></Fragment>)}
        </dl>
      ) : null}
      {c.trend.buckets.length > 1 ? <Trend c={c} big={big} /> : null}
    </button>
  );
}

/** 件数の推移（在の記録の数の棒）。 */
function Trend({ c, big }: { c: Card; big: boolean }) {
  const { buckets, counts, unit } = c.trend;
  const max = Math.max(1, ...counts);
  const h = big ? 48 : 24;
  const word = unit === "day" ? "日" : unit === "week" ? "週" : "月";
  return (
    <div className="cardTrend mt-auto border-t pt-1.5">
      <div className="mb-0.5 text-muted-foreground">確認の数（{word}ごと）</div>
      <svg viewBox={`0 0 ${counts.length} ${h}`} preserveAspectRatio="none" className="block w-full" style={{ height: h }} role="img"
        aria-label={`確認の数（${word}ごと）: ${counts.join("・")}`}>
        {counts.map((n, i) => (
          <rect key={buckets[i].start} x={i + 0.1} width={0.8} y={h - (n / max) * h} height={(n / max) * h} fill="var(--s1, #2563eb)">
            <title>{`${buckets[i].title}: ${n}`}</title>
          </rect>
        ))}
      </svg>
    </div>
  );
}
