// レポートのグラフ 1 つ: 題・説明・グラフ（ECharts）と、同じ値の表への切り替え・CSV の保存。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChartColumnIcon, DownloadIcon, Table2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/app";
import { cn } from "@/lib/utils";
import { osDark } from "../../core/dark";
import type { EChartsType } from "../../chart/echarts";
import { fileStamp, safeName, saveCsv } from "../../export/save";
import { csvText } from "../../sql/csv";
import { openChart, palette } from "../../ui/sql/Chart";
import type { Palette } from "../../ui/sql/chart-option";
import { ticketSource } from "../more/base";

export interface Sheet { columns: string[]; rows: (string | number | null)[][] }

export function TicketChart({ title, about, option, sheet, height = 220, empty, actions, className, bare }: {
  title: string; about?: ReactNode; option: (p: Palette) => object; sheet: Sheet; height?: number; empty?: string; actions?: ReactNode; className?: string; bare?: boolean;
}) {
  const [table, setTable] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const dark = osDark.value;
  const none = empty !== undefined;
  const on = !table && !none;
  useEffect(() => {
    if (!on || !host.current) return;
    const o = openChart(host.current, 1);
    chart.current = o.chart;
    return () => { chart.current = null; o.close(); };
  }, [on]);
  const made = useMemo(() => (none ? null : option(palette())), [option, dark, none]);
  useEffect(() => { if (made && chart.current) chart.current.setOption(made as Record<string, unknown>, { notMerge: true }); }, [made, on]);
  return (
    <section aria-label={title} className={cn("flex min-w-0 flex-col gap-1", !bare && "rounded-lg border bg-background p-3", className)}>
      <div className="flex min-h-6 flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {about ? <Note>{about}</Note> : null}
        <span className="ml-auto flex items-center gap-1">
          {actions}
          {none ? null : (
            <>
              <Button variant="ghost" size="icon-xs" aria-pressed={table} aria-label={table ? "グラフで表示" : "表で表示"} title={table ? "グラフで表示" : "表で表示"} onClick={() => setTable(!table)}>{table ? <ChartColumnIcon /> : <Table2Icon />}</Button>
              <Button variant="ghost" size="icon-xs" aria-label={`${title}を CSV で保存`} title="CSV で保存" onClick={() => saveCsv(`${safeName(title)}_${fileStamp()}.csv`, csvText(sheet.columns, sheet.rows), ticketSource(sheet.rows.length))}><DownloadIcon /></Button>
            </>
          )}
        </span>
      </div>
      {none ? <div className="flex items-center justify-center" style={{ height: Math.min(height, 120) }}><Note>{empty}</Note></div>
        : table ? <SheetTable sheet={sheet} height={height} />
          : <div ref={host} className="echart w-full" role="img" aria-label={`${title}のグラフ`} style={{ height }} />}
    </section>
  );
}

export function SheetTable({ sheet, height }: { sheet: Sheet; height?: number }) {
  return (
    <div className="overflow-auto rounded-md border" style={{ maxHeight: height }}>
      <table className="w-full text-xs">
        <thead><tr>{sheet.columns.map((c, i) => <th key={c} className={cn("sticky top-0 border-b bg-muted px-2 py-1 font-semibold whitespace-nowrap", i ? "text-right" : "text-left")}>{c}</th>)}</tr></thead>
        <tbody>{sheet.rows.map((r, i) => <tr key={i} className="border-b last:border-b-0">{r.map((v, k) => <td key={k} className={cn("px-2 py-1", k ? "text-right tabular-nums" : "")}>{typeof v === "number" ? v.toLocaleString("ja-JP") : v ?? "—"}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
