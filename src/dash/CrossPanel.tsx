// クロス集計表のパネル（計算と並びは dash/cross.ts）。
// ます・行の見出しを押すとその値でほかのパネルを絞り込み（Ctrl・Shift で足す・外す）、列の見出しは並べ替え、▾ は折りたたみ、右クリックはメニュー。
// 見えている行だけ描く。行の見出し（左）・列の見出し（上）・合計（下・右）はスクロールしても残す。
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { signal } from "@preact/signals-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { fmtNum } from "../ui/sql/chart-model";
import type { Answer } from "../ui/sql/state";
import { compareName } from "./compare";
import {
  type CrossBy, type CrossCol, type CrossGrid, type CrossLine, type CrossNode, type CrossShow, type CrossSpec, type CrossView,
  additive, crossDigits, crossDims, crossGrid, crossSheet, crossView, dimName, heatAt, heatRange, isShare, newCross, shownValue, sortGrid, valueName,
} from "./cross";
import { matching } from "./link";
import * as masters from "./masters";
import { metricsFor } from "./metrics";
import type { Panel } from "./model";
import { textWidth } from "./TablePanel";
import { type TaxonomyMaster, kindOf } from "./trees";
import { ValueMenu, useValueMenu } from "./ValueMenu";
import { fmtDigits } from "./values";
import * as st from "./state";

/** 見ている人が変えた見え方（折りたたみ・並べ替え。開いている間だけ。CSV も見えている形で出すため、ここに置く）。 */
interface Seen { collapsed: ReadonlySet<string>; by: CrossBy | null }
const seen = signal<Record<string, Seen>>({});
const PLAIN: Seen = { collapsed: new Set(), by: null };
const see = (id: string, patch: Partial<Seen>) => { seen.value = { ...seen.peek(), [id]: { ...(seen.peek()[id] ?? PLAIN), ...patch } }; };

const ROW_H = 24;
/** 値の列・行の見出しの幅の限り（px）。 */
const COL_W: [number, number] = [56, 200];
const HEAD_W: [number, number] = [120, 340];
const INDENT = 14;
/** 幅を測る行の数。 */
const MEASURE_ROWS = 400;

/** 分類体系の順（分類 → 番号）。 */
const orderOf = (t: TaxonomyMaster | null) => new Map((t?.classes ?? []).map((c) => [kindOf(c.path), c.order]));

/** 答え → 並べた木と、出す行・列。 */
function shape(p: Panel, a: Answer, prev: st.PanelResult["prev"], now: Seen, tax: TaxonomyMaster | null): { grid: CrossGrid; view: CrossView } {
  const spec = p.cross ?? newCross();
  const before = spec.show === "diff" && prev && "answer" in prev ? { rows: prev.answer.rows, shift: prev.shift } : null;
  const grid = crossGrid(spec, a.rows, before);
  sortGrid(grid, orderOf(tax), now.by);
  return { grid, view: crossView(grid, now.collapsed) };
}

/** 今の見せ方（前の期間がないときは値のまま）。 */
const showOf = (spec: CrossSpec, prev: st.PanelResult["prev"]): CrossShow => (spec.show === "diff" && !(prev && "answer" in prev) ? "value" : spec.show);

/** 今見えている形の表（CSV・データを見る）。 */
export function crossSeen(p: Panel, r: st.PanelResult | undefined): { columns: string[]; rows: SqlValue[][] } | null {
  if (!r?.answer) return null;
  const { grid, view } = shape(p, r.answer, r.prev, seen.peek()[p.id] ?? PLAIN, masters.taxonomy.peek());
  return crossSheet(grid, view, showOf(grid.spec, r.prev));
}

const SHOW_LABELS: [CrossShow, string, string][] = [
  ["value", "値", "集計した値"], ["row", "行の %", "行の合計に占める割合"], ["col", "列の %", "列の合計に占める割合"], ["all", "全体の %", "全体の合計に占める割合"],
  ["diff", "前の期間との差", "上の欄の期間と、比較の対象（編集の「比較の対象」）との差"],
];
const firstLabel = (s: CrossSpec) => (s.values.every((v) => v.measure === "count" && !v.metric) ? "件数" : "値");

/** 題の行の、見せ方の切り替え（幅がなければ選ぶ欄に）。 */
export function CrossSwitch({ p }: { p: Panel }) {
  const spec = p.cross;
  if (!spec || !p.text) return null;
  const list = SHOW_LABELS.filter(([k]) => k === "value" || k === "diff" || spec.values.some(additive)).map(([k, l, h]): [CrossShow, string, string] => [k, k === "value" ? firstLabel(spec) : l, h]);
  const put = (k: CrossShow) => st.setCrossShow(p.id, k);
  return (
    <span className="crossSwitch shrink-0" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <ButtonGroup className="@max-[34rem]/head:hidden" aria-label="表示方法">
        {list.map(([k, label, hint]) => (
          <Button key={k} variant={spec.show === k ? "default" : "outline"} size="xs" className="h-6 px-2 text-[11px]" aria-pressed={spec.show === k} title={hint} onClick={() => put(k)}>{label}</Button>
        ))}
      </ButtonGroup>
      <NativeSelect size="sm" containerClassName="@[34rem]/head:hidden" className="h-6 py-0 text-[11px]" value={spec.show} aria-label="表示方法" onChange={(e) => put(e.target.value as CrossShow)}>
        {list.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
      </NativeSelect>
    </span>
  );
}

export function CrossBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const now = seen.value[p.id] ?? PLAIN;
  const tax = masters.taxonomy.value;
  const { grid, view } = useMemo(() => shape(p, a, r?.prev, now, tax), [p, a, r?.prev, now, tax]);
  const { spec } = grid;
  const show = showOf(spec, r?.prev);
  const metrics = st.layout.value.metrics;
  const digits = useMemo(() => {
    const auto = crossDigits(spec, a.rows);
    return spec.values.map((v, i) => (v.metric ? metricsFor(metrics ?? [], p.data).find((m) => m.name === v.metric)?.digits : null) ?? auto[i]);
  }, [spec, a.rows, metrics, p.data]);
  const text = (n: number | null, v: number): string => {
    if (n === null) return "";
    if (isShare(spec, v, show)) return `${(n * 100).toFixed(1)}%`;
    const t = digits[v] === null ? fmtNum(Math.abs(n)) : fmtDigits(Math.abs(n), digits[v]);
    return show === "diff" ? (n === 0 ? "±0" : `${n > 0 ? "+" : "−"}${t}`) : `${n < 0 ? "-" : ""}${t}`;
  };
  const range = useMemo(() => heatRange(grid, view, show), [grid, view, show]);
  const [menu, setMenu] = useValueMenu();

  // 選んだます。強調のときは、いちばん細かいますだけ（合計は、選んだ記録を少しでも含めば当たるため）
  const own = st.selections.value.find((x) => x.panel === p.id);
  const marks = useMemo(() => {
    if (p.link !== "highlight") return { any: r?.marked ?? new Set<number>(), picked: r?.marked ?? new Set<number>() };
    const picked = own ? matching(a.columns, a.rows, crossDims(spec), own.tuples) : new Set<number>();
    return { any: r?.marked ?? new Set<number>(), picked };
  }, [p.link, r?.marked, own, a, spec]);
  const isOn = (l: CrossLine, c: CrossCol) => {
    const i = grid.at(l.node, c.node);
    if (i < 0) return false;
    if (marks.picked.has(i)) return true;
    return p.link === "highlight" && l.kind !== "total" && l.kind !== "group" && c.kind === "leaf" && marks.any.has(i);
  };
  const lineOn = (n: CrossNode) => { const i = grid.at(n, grid.colRoot); return i >= 0 && marks.picked.has(i); };

  const pick = (row: CrossNode, col: CrossNode, e: MouseEvent) => {
    const i = grid.at(row, col);
    // 全体の合計は、選択を外す
    if (!row.level && !col.level) st.selectRows(p, []);
    else if (i >= 0) st.selectRows(p, [i], e.ctrlKey || e.metaKey || e.shiftKey);
  };
  const ask = (row: CrossNode, col: CrossNode, v: number, e: MouseEvent) => {
    const i = grid.at(row, col);
    if (i < 0) return;
    e.preventDefault();
    setMenu({ rows: [i], column: a.columns[spec.rows.length + spec.cols.length + v], x: e.clientX, y: e.clientY });
  };
  const toggle = (n: CrossNode) => {
    const next = new Set(now.collapsed);
    if (!next.delete(n.key)) next.add(n.key);
    see(p.id, { collapsed: next });
  };
  // 並べ替え: 大きい順 → 小さい順 → 決めた並び
  // 決めた並び「多い順」は元の値の順なので、合計が同じ順に見えない見せ方（行の %・差）では印を付けない
  const by = now.by ?? (spec.sort === "total" && show !== "row" && show !== "diff" ? { col: "", v: 0, desc: true } : null);
  const isBy = (c: CrossCol) => by !== null && by.col === c.node.key && by.v === c.v;
  const sortBy = (c: CrossCol) => see(p.id, { by: !isBy(c) ? { col: c.node.key, v: c.v, desc: true } : by!.desc ? { ...by!, desc: false } : null });

  const scroller = useRef<HTMLDivElement>(null);
  const last = view.lines.at(-1);
  const foot = last?.kind === "total" ? last : null;
  const body = foot ? view.lines.slice(0, -1) : view.lines;
  const virtual = useVirtualizer({ count: body.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_H, overscan: 12 });
  const items = virtual.getVirtualItems();
  const pad = items.length ? [items[0].start, virtual.getTotalSize() - items[items.length - 1].end] : [0, 0];

  const widths = useMemo(() => {
    const family = getComputedStyle(scroller.current ?? document.body).fontFamily || "sans-serif";
    const [normal, bold] = [`12px ${family}`, `600 12px ${family}`];
    const within = (n: number, [lo, hi]: [number, number]) => Math.round(Math.min(hi, Math.max(lo, n)));
    const step = Math.max(1, Math.ceil(view.lines.length / MEASURE_ROWS));
    const sample = view.lines.filter((l, i) => i % step === 0 || l.kind === "total");
    const names = view.heads.at(-1)!;
    // いちばん下の見出しと、値が 2 つ以上のときは上の見出しを等分した幅
    const upper = view.heads.length > 1 && spec.values.length > 1 ? view.heads.at(-2)!.flatMap((h) => Array.from({ length: h.span }, () => textWidth(h.text, bold) / h.span)) : [];
    const cols = view.cols.map((c, i) => within(Math.max(textWidth(names[i].text, bold) + 16, upper[i] ?? 0, ...sample.map((l) => (l.values ? textWidth(text(shownValue(grid, l.node, c.node, c.v, show), c.v), bold) : 0))) + 14, COL_W));
    const head = within(Math.max(textWidth(corner(spec), bold) + 16, ...sample.map((l) => textWidth(l.node.label, l.kind === "leaf" ? normal : bold) + l.node.level * INDENT)) + 24, HEAD_W);
    return { head, cols };
  }, [grid, view, show, digits]); // eslint-disable-line react-hooks/exhaustive-deps
  // 合計の列は右に残す（右からの位置）。見出しと合計で幅の半分を超えるときは、ますが隠れるので残さない
  const [room, setRoom] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRoom(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const kept = widths.head + view.cols.reduce((n, c, i) => n + (c.kind === "total" ? widths.cols[i] : 0), 0) <= room / 2;
  const rights = view.cols.map((c, i) => (kept && c.kind === "total" && spec.cols.length ? widths.cols.slice(i + 1).reduce((x, y) => x + y, 0) : null));

  const tip = (l: CrossLine, c: CrossCol): string => {
    const n = grid.value(l.node, c.node, c.v);
    const names = [trail(l.node), spec.cols.length ? trail(c.node) : ""].filter(Boolean).join(" × ") || "合計";
    const value = `${valueName(spec.values[c.v])} ${n === null ? "なし" : fmtNum(n)}`;
    if (show === "diff") { const b = grid.before(l.node, c.node, c.v); return `${names}\n${value}（前 ${b === null ? "なし" : fmtNum(b)}）`; }
    if (n === null || !additive(spec.values[c.v])) return `${names}\n${value}`;
    const share = (k: CrossShow, label: string) => { const x = shownValue(grid, l.node, c.node, c.v, k); return x === null ? [] : [`${label} ${(x * 100).toFixed(1)}%`]; };
    return `${names}\n${value}（${[...(spec.cols.length ? share("row", "行の") : []), ...(spec.rows.length && spec.cols.length ? share("col", "列の") : []), ...share("all", "全体の")].join("・")}）`;
  };
  const cells = (l: CrossLine): ReactNode => view.cols.map((c, i) => {
    const n = l.values ? shownValue(grid, l.node, c.node, c.v, show) : null;
    const strong = l.kind !== "leaf" || c.kind !== "leaf";
    const heat = spec.heat && n !== null && range[c.v] && l.kind === "leaf" && (c.kind === "leaf" || !spec.cols.length) ? heatAt(show === "diff" ? Math.abs(n) : n, range[c.v]!) : 0;
    const on = isOn(l, c);
    return (
      <td key={i} data-col={i} aria-selected={on} title={l.values && (n !== null || show === "diff") ? tip(l, c) : undefined}
        className={cn("overflow-hidden border-b border-border/60 px-1.5 text-right text-ellipsis whitespace-nowrap tabular-nums", grid.at(l.node, c.node) >= 0 && l.values && "cursor-pointer hover:underline",
          strong && "font-semibold", l.kind === "total" ? "bg-muted" : c.kind === "total" && spec.cols.length ? "bg-card" : "", rights[i] !== null && "sticky z-[1]",
          show === "diff" && !heat && n !== null && n !== 0 && (n > 0 ? "text-emerald-700 dark:text-emerald-400" : "text-rose-700 dark:text-rose-400"),
          on && "font-bold outline-2 -outline-offset-2 outline-primary")}
        style={{ ...(rights[i] !== null ? { right: rights[i]! } : {}), ...(heat ? { background: heatColor(show !== "diff" ? "var(--s1)" : n! > 0 ? "#059669" : "#e11d48", heat) } : {}) }}
        onClick={l.values ? (e) => pick(l.node, c.node, e) : undefined} onContextMenu={l.values ? (e) => ask(l.node, c.node, c.v, e) : undefined}>
        {text(n, c.v)}
      </td>
    );
  });
  const headCell = (l: CrossLine): ReactNode => {
    const on = lineOn(l.node);
    const has = grid.at(l.node, grid.colRoot) >= 0;
    return (
      <th scope="row" title={l.node.hint || l.node.label} aria-selected={on}
        className={cn("sticky left-0 z-[2] overflow-hidden border-r border-b border-border/60 px-1.5 text-left text-ellipsis whitespace-nowrap", l.kind === "leaf" ? "font-normal" : "font-semibold",
          l.kind === "total" ? "bg-muted" : "bg-card", has && "cursor-pointer hover:underline", on && "font-bold outline-2 -outline-offset-2 outline-primary")}
        style={{ paddingLeft: 6 + Math.max(0, l.node.level - 1) * INDENT + (l.kind === "leaf" && spec.rows.length > 1 ? INDENT + 2 : 0) }}
        onClick={(e) => pick(l.node, grid.colRoot, e)} onContextMenu={(e) => ask(l.node, grid.colRoot, 0, e)}>
        {l.kind === "group" ? (
          <button type="button" className="mr-0.5 inline-flex align-[-2px] text-muted-foreground hover:text-foreground" aria-expanded={l.open} aria-label={`「${l.node.label}」を${l.open ? "折りたたむ" : "開く"}`}
            onClick={(e) => { e.stopPropagation(); toggle(l.node); }}>{l.open ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}</button>
        ) : null}
        {l.node.label}
      </th>
    );
  };
  const prev = r?.prev;
  const notes = [
    [spec.rows.length ? `${view.leafRows.toLocaleString("ja-JP")} 行` : "", spec.cols.length ? `${view.leafCols.toLocaleString("ja-JP")} 列` : ""].filter(Boolean).join(" × "),
    view.cutCols ? `列は${view.newest ? "新しい" : "先頭の"} ${(view.leafCols - view.cutCols).toLocaleString("ja-JP")} まで（ほか ${view.cutCols.toLocaleString("ja-JP")} 列。合計には含む）` : "",
    view.cutRows ? `行は ${(view.leafRows - view.cutRows).toLocaleString("ja-JP")} まで（ほか ${view.cutRows.toLocaleString("ja-JP")} 行。合計には含む）` : "",
    spec.show === "diff" && prev ? ("why" in prev ? `${compareName(prev.how)}: ${prev.why}` : `${compareName(prev.how)}（${prev.range[0]}〜${prev.range[1]}）との差`) : "",
    r?.base ? "他のパネルの選択で絞り込み中" : "",
  ].filter(Boolean);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={scroller} className="crossPanel min-h-0 flex-1 overflow-auto rounded-md border" role="region" aria-label="クロス集計表">
        <table className="min-w-full table-fixed border-separate border-spacing-0 text-xs" style={{ width: widths.head + widths.cols.reduce((x, y) => x + y, 0) }}>
          <colgroup><col style={{ width: widths.head }} />{widths.cols.map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
          <thead>
            {view.heads.map((row, h) => {
              let from = 0;
              return (
                <tr key={h} style={{ height: ROW_H }}>
                  {h === 0 ? (
                    <th rowSpan={view.heads.length} className="sticky top-0 left-0 z-[4] overflow-hidden border-r border-b bg-muted px-1.5 text-left align-bottom font-semibold text-ellipsis whitespace-nowrap" title={spec.rows.map(dimName).join(" ▸ ")}>{corner(spec)}</th>
                  ) : null}
                  {row.map((x, i) => {
                    const at = from;
                    from += x.span;
                    const c = x.col;
                    const right = rights[at] === null ? null : rights[at + x.span - 1];
                    const sorted = c && isBy(c);
                    return (
                      <th key={i} colSpan={x.span} title={x.hint || (c ? "押すと、この列の値で並べ替え（大きい順・小さい順・設定した並び順）" : x.text)} aria-sort={sorted ? (by!.desc ? "descending" : "ascending") : undefined}
                        className={cn("sticky overflow-hidden border-b bg-muted px-1.5 font-semibold text-ellipsis whitespace-nowrap", right !== null ? "z-[3]" : "z-[2]", x.span > 1 || !c ? "text-center" : "text-right", h < view.heads.length - 1 && x.text && "border-border/60")}
                        style={{ top: h * ROW_H, ...(right !== null ? { right } : {}) }}
                        onContextMenu={c && c.node.level ? (e) => ask(grid.rowRoot, c.node, c.v, e) : undefined}>
                        {c ? (
                          <button type="button" className="inline-flex max-w-full items-center gap-0.5 hover:text-primary" onClick={() => sortBy(c)}>
                            <span className="overflow-hidden text-ellipsis">{x.text}</span>
                            {sorted ? (by!.desc ? <ArrowDownIcon className="size-3 shrink-0" /> : <ArrowUpIcon className="size-3 shrink-0" />) : null}
                          </button>
                        ) : x.text}
                      </th>
                    );
                  })}
                </tr>
              );
            })}
          </thead>
          <tbody>
            {pad[0] > 0 ? <tr aria-hidden style={{ height: pad[0] }} /> : null}
            {items.map((it) => {
              const l = body[it.index];
              return <tr key={l.node.key} data-line={l.kind} style={{ height: ROW_H }}>{headCell(l)}{cells(l)}</tr>;
            })}
            {pad[1] > 0 ? <tr aria-hidden style={{ height: pad[1] }} /> : null}
          </tbody>
          {foot ? <tfoot className="sticky bottom-0 z-[3]"><tr data-line="total" style={{ height: ROW_H }}>{headCell(foot)}{cells(foot)}</tr></tfoot> : null}
        </table>
      </div>
      <ValueMenu p={p} a={a} at={menu} onClose={() => setMenu(null)} />
      <Note className="crossNote h-5 shrink-0 overflow-hidden pt-1 leading-4 text-ellipsis whitespace-nowrap" title={notes.join("・")}>{notes.join("・")}</Note>
    </div>
  );
}

/** 左上の見出し（行にした列の名前）。 */
const corner = (s: CrossSpec) => [...new Set(s.rows.map((d) => (d.depth ? d.column : dimName(d))))].join(" ▸ ");
/** 見出しの道（「船舶 › コンテナ船」。根は ""）。 */
const trail = (n: CrossNode): string => (n.level > 1 ? `${trail(n.parent!)} › ${n.label}` : n.level ? n.label : "");
/** 数の濃さの色（差は増えた・減ったで 2 色）。濃くても上の文字が読める所まで。 */
const heatColor = (color: string, share: number) => `color-mix(in srgb, ${color} ${Math.round(4 + 44 * share)}%, transparent)`;
