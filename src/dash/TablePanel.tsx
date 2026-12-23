// 表のパネル（TanStack Table で並べ替え、TanStack Virtual で見えている行だけ描く: 数万行でも軽い）。
// 行を押すと選ぶ（Ctrl・Shift で足す・外す）。印を付けた行（選択・強調）は色を付け、見えていなければその行へ送る。
import { useEffect, useMemo, useRef, useState } from "react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { createSortedRowModel, rowSortingFeature, tableFeatures, useTable, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { cellText } from "../sql/csv";
import { fmtNum } from "../ui/sql/chart-model";
import type { Look } from "./script";
import { PIC_EM, SkyText, skyParts } from "./SkyText";

const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel() });
type Row = SqlValue[];

/** 行の高さ（px）。 */
const ROW_H = 24;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "bigint" ? Number(v) : null);
/** 並べ替えの比べ方（空は最後、数は数として、文字は日本語の順）。 */
function compare(a: SqlValue, b: SqlValue): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  const [x, y] = [num(a), num(b)];
  if (x !== null && y !== null) return x - y;
  return String(a).localeCompare(String(b), "ja");
}
const show = (v: SqlValue) => (num(v) !== null && typeof v !== "string" ? fmtNum(num(v)!) : cellText(v));

/** 列の幅の上限・下限（px）。 */
const MAX_W = 384;
const MIN_W = 40;
/** 列の幅を測る行の数（多いときは間引く）。 */
const MEASURE_ROWS = 1500;
/** マスの左右の余白・枠（px。px-1.5 の両側と、丸めの分）。 */
const CELL_PAD = 14;
/** 見出しの並べ替えの矢印の分（px）。 */
const SORT_ICON = 14;

let ruler: CanvasRenderingContext2D | null = null;
/** 文字の幅（px）。canvas で測る（DOM に置かずに）。 */
export function textWidth(text: string, font: string): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length * 7;
  if (ruler.font !== font) ruler.font = font;
  return ruler.measureText(text).width;
}

/** 本文の文字の大きさ（px）。 */
const TEXT_PX = 12;
/** マスの中身の幅（px）。天気アイコンを絵で出す所は、絵の幅で。 */
function cellWidth(text: string, font: string): number {
  const parts = skyParts(text);
  return parts ? parts.reduce((w, x) => w + (typeof x === "string" ? textWidth(x, font) : PIC_EM * TEXT_PX), 0) : textWidth(text, font);
}

/**
 * 列の幅（px）: 見出しと、全体の行（絞り込む前。多いときは間引いて）の中身の広いほうで決める。
 * 見えている行だけで決めると、スクロール・絞り込みのたびに幅が変わるため。DOM なし（font は呼ぶ側が渡す）。
 */
export function columnWidths(columns: string[], rows: SqlValue[][], shown: number[], font: { normal: string; bold: string }): number[] {
  const step = Math.max(1, Math.ceil(rows.length / MEASURE_ROWS));
  return shown.map((i) => {
    let w = textWidth(columns[i], font.bold) + SORT_ICON;
    for (let r = 0; r < rows.length && w < MAX_W; r += step) {
      const t = show(rows[r][i]);
      // 長い文字は上限を超えるので、測らずに上限に
      if (t.length > 120) { w = MAX_W; break; }
      if (t) w = Math.max(w, cellWidth(t, font.normal));
    }
    return Math.round(Math.min(MAX_W, Math.max(MIN_W, w + CELL_PAD)));
  });
}

export interface TableProps {
  columns: string[];
  rows: SqlValue[][];
  /** 列の幅を決める行（ほかの選択で絞り込む前の全体。なければ rows）。 */
  widthRows?: SqlValue[][];
  /** 印を付ける行（元の番号）。 */
  marked: Set<number>;
  /** 押せる（押して選ぶ・押して絞り込み）。 */
  clickable: boolean;
  onPick: (row: number, add: boolean) => void;
  /** 行ごとの見た目（式の style。元の番号の順）。 */
  looks: (Look | null)[] | null;
  /** マスを右クリック（元の行の番号・列の名前・画面の座標）。 */
  onContext?: (row: number, column: string, x: number, y: number) => void;
}

export function TablePanel({ columns, rows, widthRows, marked, clickable, onPick, looks, onContext }: TableProps) {
  const [sorting, setSorting] = useState<SortingState>([]);
  // 並べ替えは列が変わったときだけ戻す（ほかのパネルの選択で行が絞られても、並べ替えたまま）
  const names = columns.join("\u0001");
  useEffect(() => setSorting([]), [names]);
  // 形状の WKT の列は出さない（長い座標の文字。地図のパネル・地図の画面で見る）
  const shown = useMemo(() => {
    const out = columns.map((_c, i) => i).filter((i) => !/^SHAPE$/i.test(columns[i]));
    return out.length ? out : columns.map((_c, i) => i);
  }, [names]); // eslint-disable-line react-hooks/exhaustive-deps
  const defs = useMemo<ColumnDef<typeof features, Row>[]>(() => shown.map((i) => ({
    id: `c${i}`, header: columns[i], accessorFn: (r: Row) => r[i], sortFn: (a, b, id) => compare(a.getValue(id) as SqlValue, b.getValue(id) as SqlValue), sortUndefined: "last",
  })), [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  // 列の幅は全体の行で決め、列が同じ間は広げるだけ（絞り込み・スクロール・読み直しで幅が揺れないように）
  const scroller = useRef<HTMLDivElement>(null);
  const kept = useRef<{ names: string; widths: number[] }>({ names: "", widths: [] });
  const measureRows = widthRows ?? rows;
  const widths = useMemo(() => {
    const el = scroller.current ?? document.body;
    const cs = getComputedStyle(el);
    const family = cs.fontFamily || "sans-serif";
    const got = columnWidths(columns, measureRows, shown, { normal: `${TEXT_PX}px ${family}`, bold: `600 ${TEXT_PX}px ${family}` });
    const before = kept.current.names === names ? kept.current.widths : [];
    const out = got.map((w, i) => Math.max(w, before[i] ?? 0));
    kept.current = { names, widths: out };
    return out;
  }, [names, shown, measureRows]); // eslint-disable-line react-hooks/exhaustive-deps
  const table = useTable({
    features, columns: defs, data: rows, state: { sorting }, onSortingChange: setSorting, getRowId: (_r: Row, i: number) => String(i), enableSortingRemoval: true,
  });
  const ordered = table.getRowModel().rows;
  const virtual = useVirtualizer({ count: ordered.length, getScrollElement: () => scroller.current, estimateSize: () => ROW_H, overscan: 12 });
  // 印が変わったとき、印の行が見えていなければ最初の印の行へ
  const markKey = marked.size ? `${marked.size}:${[...marked].slice(0, 3).join(",")}` : "";
  useEffect(() => {
    if (!marked.size) return;
    const items = virtual.getVirtualItems();
    if (items.some((it) => marked.has(ordered[it.index]?.index ?? -1))) return;
    const at = ordered.findIndex((r) => marked.has(r.index));
    if (at >= 0) virtual.scrollToIndex(at, { align: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markKey]);
  const headers = table.getHeaderGroups()[0]?.headers ?? [];
  const items = virtual.getVirtualItems();
  const pad = items.length ? [items[0].start, virtual.getTotalSize() - items[items.length - 1].end] : [0, 0];
  return (
    <div ref={scroller} className="tablePanel min-h-0 flex-1 overflow-auto rounded-md border" role="region" aria-label="表">
      <table className="min-w-full table-fixed border-collapse text-xs" style={{ width: widths.reduce((a, b) => a + b, 0) }}>
        <colgroup>{widths.map((w, i) => <col key={shown[i]} style={{ width: w }} />)}</colgroup>
        <thead>
          <tr>
            {headers.map((h) => {
              const sorted = h.column.getIsSorted();
              return (
                <th key={h.id} className="sticky top-0 z-[1] h-7 overflow-hidden border-b bg-muted px-1.5 text-left font-semibold whitespace-nowrap">
                  <button type="button" className="inline-flex max-w-full items-center gap-0.5 hover:text-primary" title="押すと並べ替え（昇順・降順・元の順）"
                    onClick={h.column.getToggleSortingHandler()}>
                    {String(h.column.columnDef.header)}
                    {sorted === "asc" ? <ArrowUpIcon className="size-3" /> : sorted === "desc" ? <ArrowDownIcon className="size-3" /> : null}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {pad[0] > 0 ? <tr aria-hidden style={{ height: pad[0] }} /> : null}
          {items.map((it) => {
            const row = ordered[it.index];
            const k = row.index;
            const look = looks?.[k] ?? null;
            const on = marked.has(k);
            return (
              <tr key={row.id} data-row={k} aria-selected={on} className={cn(clickable && "cursor-pointer hover:bg-accent/60", on && "bg-accent font-medium")}
                style={{ height: ROW_H, color: look?.color, background: on ? undefined : look?.background }}
                onClick={(e) => { if (clickable) onPick(k, e.ctrlKey || e.metaKey || e.shiftKey); }}>
                {shown.map((i) => {
                  const c = columns[i];
                  const cell = look?.cells?.[c];
                  return (
                    <td key={i} className="overflow-hidden border-b border-border/60 px-1.5 text-ellipsis whitespace-nowrap" style={{ color: cell?.color, background: cell?.background }}
                      onContextMenu={onContext ? (e) => { e.preventDefault(); onContext(k, c, e.clientX, e.clientY); } : undefined}>
                      <SkyText text={cell?.text ?? show(rows[k][i])} />
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {pad[1] > 0 ? <tr aria-hidden style={{ height: pad[1] }} /> : null}
        </tbody>
      </table>
    </div>
  );
}
