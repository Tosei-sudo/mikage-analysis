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

export interface TableProps {
  columns: string[];
  rows: SqlValue[][];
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

export function TablePanel({ columns, rows, marked, clickable, onPick, looks, onContext }: TableProps) {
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
  const table = useTable({
    features, columns: defs, data: rows, state: { sorting }, onSortingChange: setSorting, getRowId: (_r: Row, i: number) => String(i), enableSortingRemoval: true,
  });
  const ordered = table.getRowModel().rows;
  const scroller = useRef<HTMLDivElement>(null);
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
      <table className="w-max min-w-full border-collapse text-xs">
        <thead>
          <tr>
            {headers.map((h) => {
              const sorted = h.column.getIsSorted();
              return (
                <th key={h.id} className="sticky top-0 z-[1] h-7 border-b bg-muted px-1.5 text-left font-semibold whitespace-nowrap">
                  <button type="button" className="inline-flex items-center gap-0.5 hover:text-primary" title="押すと並べ替え（昇順・降順・元の順）"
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
                    <td key={i} className="max-w-[24rem] overflow-hidden border-b border-border/60 px-1.5 text-ellipsis whitespace-nowrap" style={{ color: cell?.color, background: cell?.background }}
                      onContextMenu={onContext ? (e) => { e.preventDefault(); onContext(k, c, e.clientX, e.clientY); } : undefined}>
                      {cell?.text ?? show(rows[k][i])}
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
