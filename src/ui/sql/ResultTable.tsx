// 結果の表（見えている行だけ描く: 20 万行でも軽い）。見出しで並べ替え、行を選ぶ（Shift で範囲、Ctrl で足す・外す）。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";

const ROW = 26;

interface Props {
  columns: string[];
  rows: SqlValue[][];
  view: number[];
  selected: Set<number>;
  onSelect: (rows: number[], add: boolean) => void;
  sort: [number, 1 | -1] | null;
  onSort: (sort: [number, 1 | -1] | null) => void;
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
    for (const r of rows.slice(0, 300)) w = Math.max(w, Math.min(48, chars(cellText(r[i])) + 1));
    return Math.min(48, w);
  }), [columns, rows]);
  const first = Math.max(0, Math.floor(top / ROW) - 10);
  const last = Math.min(view.length, Math.ceil((top + height) / ROW) + 10);
  const pick = (e: MouseEvent, pos: number) => {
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
    <div class="resultTable" ref={box} onScroll={(e) => setTop((e.currentTarget as HTMLDivElement).scrollTop)} tabIndex={0}>
      <table style={{ width: `calc(${widths.reduce((s, w) => s + w, 0) + 6}ch + ${columns.length * 12}px)` }}>
        <colgroup><col style={{ width: "6ch" }} />{widths.map((w, i) => <col key={i} style={{ width: `calc(${w}ch + 12px)` }} />)}</colgroup>
        <thead>
          <tr>
            <th class="num">#</th>
            {columns.map((c, i) => (
              <th key={i} onClick={() => head(i)} title="クリックで並べ替え（もう一度で逆順、3 回目で元の順）">
                {c}{sort && sort[0] === i ? (sort[1] === 1 ? " ▲" : " ▼") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {first > 0 ? <tr style={{ height: `${first * ROW}px` }} /> : null}
          {view.slice(first, last).map((r, k) => (
            <tr key={r} class={selected.has(r) ? "sel" : ""} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }} onClick={(e) => pick(e as MouseEvent, first + k)}>
              <td class="num">{r + 1}</td>
              {rows[r].map((v, i) => <td key={i} class={typeof v === "number" ? "n" : v === null ? "null" : ""} title={cellText(v).length > 40 ? cellText(v) : undefined}>{v === null ? "NULL" : cellText(v)}</td>)}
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
