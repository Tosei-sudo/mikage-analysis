// 結果の表（見えている行だけ描く: 20 万行でも軽い）。見出しで並べ替え、行を選ぶ（Shift で範囲、Ctrl で足す・外す）。
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { cellText } from "../../sql/csv";

const ROW = 26;
/** 見出しと升目（行の高さは ROW に合わせる）。 */
const TH = "sticky top-0 z-[1] h-8 overflow-hidden text-ellipsis whitespace-nowrap border-b bg-muted px-1.5 text-left font-semibold";
const TD = "h-[26px] overflow-hidden text-ellipsis whitespace-nowrap border-b border-border/60 px-1.5";

interface Props {
  columns: string[];
  rows: SqlValue[][];
  view: number[];
  selected: Set<number>;
  onSelect: (rows: number[], add: boolean) => void;
  sort: [number, 1 | -1] | null;
  onSort: (sort: [number, 1 | -1] | null) => void;
}

const WKT = /^\s*(?:MULTI)?(POINT|LINESTRING|POLYGON)\s*(?:ZM?\s*|M\s*)?\(/i;
const SHAPES: Record<string, string> = { POINT: "点", LINESTRING: "線", POLYGON: "面" };
/** 升目に出す文字。長い形状（WKT）は「面（24 点）」のように短く（CSV・コピー・地図は元のまま）。 */
function cellShown(v: SqlValue): string {
  const text = cellText(v);
  const kind = typeof v === "string" && text.length > 48 ? WKT.exec(text)?.[1] : undefined;
  if (!kind) return text;
  let n = 1;
  for (let i = text.indexOf(","); i >= 0; i = text.indexOf(",", i + 1)) n++;
  return `${SHAPES[kind.toUpperCase()]}（${n.toLocaleString("ja-JP")} 点）`;
}
/** 指したときに出す全文（長い形状は初めだけ）。 */
function cellTitle(v: SqlValue, shown: string): string | undefined {
  const text = cellText(v);
  if (shown === text) return text.length > 40 ? text : undefined;
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

/** 文字の幅（ch。全角は 2）。 */
const chars = (text: string) => [...text].reduce((n, ch) => n + (ch.charCodeAt(0) >= 0x2e80 ? 2 : 1), 0);

export function ResultTable({ columns, rows, view, selected, onSelect, sort, onSort }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(400);
  const anchor = useRef<number | null>(null);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setHeight(e.contentRect.height));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
    setTop(0);
  }, [rows]);
  const widths = useMemo(() => columns.map((c, i) => {
    let w = Math.max(4, chars(c) + 2);
    for (const r of rows.slice(0, 300)) w = Math.max(w, Math.min(48, chars(cellShown(r[i]).slice(0, 60)) + 1));
    return Math.min(48, w);
  }), [columns, rows]);
  const first = Math.max(0, Math.floor(top / ROW) - 10);
  const last = Math.min(view.length, Math.ceil((top + height) / ROW) + 10);
  const pick = (e: ReactMouseEvent, pos: number) => {
    const r = view[pos];
    if (e.shiftKey && anchor.current !== null) {
      const [a, b] = [Math.min(anchor.current, pos), Math.max(anchor.current, pos)];
      onSelect(view.slice(a, b + 1), e.ctrlKey || e.metaKey);
      return;
    }
    anchor.current = pos;
    if (e.ctrlKey || e.metaKey) onSelect([r], true);
    else onSelect(selected.size === 1 && selected.has(r) ? [] : [r], false);
  };
  const head = (i: number) => {
    const next: [number, 1 | -1] | null = !sort || sort[0] !== i ? [i, 1] : sort[1] === 1 ? [i, -1] : null;
    onSort(next);
  };
  return (
    <div className="resultTable min-h-[120px] flex-1 overflow-auto rounded-md border bg-surface outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" ref={box}
      onScroll={(e) => setTop(e.currentTarget.scrollTop)} tabIndex={0}>
      <table className="table-fixed border-collapse text-xs" style={{ width: `calc(${widths.reduce((s, w) => s + w, 0) + 6}ch + ${columns.length * 12}px)` }}>
        <colgroup><col style={{ width: "6ch" }} />{widths.map((w, i) => <col key={i} style={{ width: `calc(${w}ch + 12px)` }} />)}</colgroup>
        <thead>
          <tr>
            <th className={cn(TH, "num text-right font-normal text-muted-foreground")}>#</th>
            {columns.map((c, i) => (
              <th key={i} className={cn(TH, "cursor-pointer hover:text-primary")} onClick={() => head(i)} title="クリックで並べ替え（再度のクリックで逆順、3 回目で元の順）">
                {c}{sort && sort[0] === i ? (sort[1] === 1 ? " ▲" : " ▼") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {first > 0 ? <tr style={{ height: `${first * ROW}px` }} /> : null}
          {view.slice(first, last).map((r, k) => (
            <tr key={r} className={cn("cursor-default hover:bg-muted/60", selected.has(r) && "sel bg-accent hover:bg-accent")} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }} onClick={(e) => pick(e, first + k)}>
              <td className={cn(TD, "num text-right text-muted-foreground tabular-nums")}>{r + 1}</td>
              {rows[r].map((v, i) => {
                const shown = cellShown(v);
                return (
                  <td key={i} className={cn(TD, typeof v === "number" && "n text-right tabular-nums", v === null && "null text-muted-foreground italic")} title={cellTitle(v, shown)}>
                    {v === null ? "NULL" : shown}
                  </td>
                );
              })}
            </tr>
          ))}
          {last < view.length ? <tr style={{ height: `${(view.length - last) * ROW}px` }} /> : null}
        </tbody>
      </table>
    </div>
  );
}

/** 表の順（並べ替えと「選んだ行だけ」）。 */
export function viewOf(rows: SqlValue[][], sort: [number, 1 | -1] | null, only: Set<number> | null): number[] {
  let out = rows.map((_r, i) => i);
  if (only) out = out.filter((i) => only.has(i));
  if (sort) {
    const [c, d] = sort;
    const rank = (v: SqlValue) => (v === null ? 3 : typeof v === "number" || typeof v === "bigint" ? 0 : typeof v === "string" ? 1 : 2);
    out.sort((a, b) => {
      const [x, y] = [rows[a][c], rows[b][c]];
      const [rx, ry] = [rank(x), rank(y)];
      if (rx !== ry) return rx - ry;
      if (x === null || y === null) return 0;
      if (rx === 0) return (Number(x) - Number(y)) * d;
      return String(x).localeCompare(String(y), "ja") * d;
    });
  }
  return out;
}
