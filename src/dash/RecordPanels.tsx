// 記録を 1 件ずつ見せるパネル: リスト（行ごとに 2 行の文字、検索、押して選ぶ）と詳細（選んだ記録の列をすべて、前・次で送る）。
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Note } from "@/components/app";
import { cellText } from "../sql/csv";
import type { Answer } from "../ui/sql/state";
import { newList, type Panel } from "./model";
import { fill, valueText } from "./values";
import * as st from "./state";
import { SkyText } from "./SkyText";

const SHAPE = /^SHAPE$/i;
/** リストの 1 件の高さ（px）。 */
const ITEM_H = 44;

/** 見せる列（形状の WKT は除く）。 */
const plainColumns = (columns: string[]) => columns.filter((c) => !SHAPE.test(c));

/** リストの既定の文字（1 行目は先頭の列、2 行目は次の 2 列）。 */
export function listTemplates(columns: string[]): [string, string] {
  const c = plainColumns(columns);
  return [c[0] ? `{${c[0]}}` : "", c.slice(1, 3).map((x) => `{${x}}`).join("・")];
}

export function ListBody({ p, a, r, onPick }: { p: Panel; a: Answer; r?: st.PanelResult; onPick: (row: number, add: boolean) => void }) {
  const spec = p.list ?? newList();
  const [q, setQ] = useState("");
  const [line, sub] = useMemo(() => {
    const [l, s] = listTemplates(a.columns);
    return [spec.line || l, spec.sub || s];
  }, [a.columns, spec.line, spec.sub]);
  const shown = useMemo(() => {
    const all = a.rows.map((_r, i) => i);
    const t = q.trim().toLowerCase();
    if (!t) return all;
    return all.filter((i) => a.rows[i].some((v, k) => !SHAPE.test(a.columns[k]) && cellText(v).toLowerCase().includes(t)));
  }, [a, q]);
  const box = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({ count: shown.length, getScrollElement: () => box.current, estimateSize: () => ITEM_H, overscan: 8 });
  const marked = r?.marked;
  const clickable = Boolean(p.data ? r?.dims?.length : p.pick);
  return (
    <div className="listPanel flex h-full min-h-0 flex-col gap-1">
      {spec.search ? (
        <label className="relative block shrink-0">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-7 pl-7 text-xs" value={q} placeholder="検索" aria-label={`${p.title || "リスト"}の検索`} onChange={(e) => setQ(e.target.value)} />
        </label>
      ) : null}
      <div ref={box} className="min-h-0 flex-1 overflow-auto" role="list">
        <div className="relative" style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map((v) => {
            const i = shown[v.index];
            const row = a.rows[i];
            const on = marked?.has(i);
            return (
              <div key={v.key} role="listitem" data-row={i}
                className={cn("listItem absolute inset-x-0 flex flex-col justify-center rounded-md border-b px-2 text-left", clickable && "cursor-pointer hover:bg-accent/50", on && "bg-primary/10 ring-1 ring-primary/40")}
                style={{ top: v.start, height: ITEM_H }}
                onClick={clickable ? (e) => onPick(i, e.ctrlKey || e.metaKey || e.shiftKey) : undefined}>
                <span className="overflow-hidden text-sm font-medium text-ellipsis whitespace-nowrap"><SkyText text={fill(line, {}, a.columns, row)} /></span>
                {sub ? <span className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground"><SkyText text={fill(sub, {}, a.columns, row)} /></span> : null}
              </div>
            );
          })}
        </div>
        {!shown.length ? <Note className="py-4 text-center">{q ? "検索に該当する記録なし" : "該当する記録なし（0 件）"}</Note> : null}
      </div>
      <Note className="shrink-0">{shown.length.toLocaleString("ja-JP")} 件{q ? `（全 ${a.rows.length.toLocaleString("ja-JP")} 件から検索）` : r?.base ? `（全体 ${r.base.rows.length.toLocaleString("ja-JP")} 件から絞り込み）` : ""}</Note>
    </div>
  );
}

export function DetailsBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  // 強調するときは、強調した記録だけを送る
  const list = useMemo(() => {
    const m = p.link === "highlight" ? r?.marked : null;
    return m?.size ? [...m].sort((x, y) => x - y) : a.rows.map((_r, i) => i);
  }, [a, r?.marked, p.link]);
  const [at, setAt] = useState(0);
  useEffect(() => setAt(0), [list]);
  const i = list[Math.min(at, list.length - 1)];
  const row = i === undefined ? null : a.rows[i];
  const cols = plainColumns(a.columns);
  const filtered = Boolean(r?.base) || (p.link === "highlight" && Boolean(r?.marked?.size));
  return (
    <div className="detailsPanel flex h-full min-h-0 flex-col gap-1">
      <div className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <Button variant="ghost" size="icon-xs" aria-label="前の記録" disabled={at <= 0} onClick={() => setAt(at - 1)}><ChevronLeftIcon /></Button>
        <span className="detailsAt tabular-nums">{list.length ? `${(Math.min(at, list.length - 1) + 1).toLocaleString("ja-JP")} / ${list.length.toLocaleString("ja-JP")}` : "0 件"}</span>
        <Button variant="ghost" size="icon-xs" aria-label="次の記録" disabled={at >= list.length - 1} onClick={() => setAt(at + 1)}><ChevronRightIcon /></Button>
        <span className="ml-1 overflow-hidden text-ellipsis whitespace-nowrap">{filtered ? "選択中の記録" : "選択なし（すべての記録）"}</span>
      </div>
      {row ? (
        <dl className="grid min-h-0 flex-1 auto-rows-min grid-cols-[minmax(5rem,max-content)_1fr] gap-x-3 gap-y-0.5 overflow-auto text-xs">
          {cols.map((c) => {
            const v = row[a.columns.indexOf(c)];
            return (
              <div key={c} className="contents">
                <dt className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground" title={c}>{c}</dt>
                <dd className="break-words whitespace-pre-wrap"><SkyText text={valueText(v)} /></dd>
              </div>
            );
          })}
        </dl>
      ) : <Note className="m-auto">該当する記録なし（0 件）</Note>}
    </div>
  );
}
