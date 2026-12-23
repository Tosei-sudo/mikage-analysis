// パネルのまわり: 題に値を差し込む・説明（ⓘ）・答えを表で見る・CSV で保存・開いたときの案内。
import { useMemo, useState } from "react";
import { DownloadIcon, InfoIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { csvText } from "../sql/csv";
import { fileStamp, safeName, saveCsv } from "../export/save";
import { ResultTable } from "../ui/sql/ResultTable";
import { crossSeen } from "./CrossPanel";
import { KIND_LABEL, type Panel } from "./model";
import { fill } from "./values";
import * as st from "./state";
import { panelSource } from "./used";

/** 題（{行数}・{列名} に今の答えの値。答えがなければ {…} を外した題）。 */
export function panelTitle(p: Panel): string {
  if (!p.title.includes("{")) return p.title;
  const a = st.results.value[p.id]?.answer;
  if (!a) return p.title.replace(/\{[^{}]*\}/g, "…");
  return fill(p.title, { 行数: a.rows.length.toLocaleString("ja-JP") }, a.columns, a.rows[0]);
}

/** 題の横の ⓘ（説明）。 */
export function PanelInfo({ p }: { p: Panel }) {
  if (!p.note?.trim()) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-xs" className="panelInfo text-muted-foreground" aria-label={`「${p.title || KIND_LABEL[p.kind]}」の説明`} onPointerDown={(e) => e.stopPropagation()}><InfoIcon /></Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 text-sm whitespace-pre-wrap">{p.note}</PopoverContent>
    </Popover>
  );
}

/** 答えのあるパネルか（表で見る・CSV で保存できる）。 */
export const hasRows = (p: Panel) => Boolean(st.results.value[p.id]?.answer) && p.kind !== "text";

/** パネルの今の答えの表（クロス集計表は、見えている行と列の形で）。 */
const seenAnswer = (p: Panel, r: st.PanelResult | undefined | null) => (p.kind === "cross" ? crossSeen(p, r ?? undefined) : r?.answer);

/** パネルの今の答え（ほかの選択で絞っていれば絞った行）を CSV で保存。 */
export function savePanelCsv(p: Panel): void {
  const a = seenAnswer(p, st.results.peek()[p.id]);
  if (!a) return;
  saveCsv(`${safeName(panelTitle(p) || KIND_LABEL[p.kind])}_${fileStamp()}.csv`, csvText(a.columns, a.rows), panelSource(p, a.rows.length));
}

const cmp = (a: SqlValue, b: SqlValue) => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "ja");
};

/** パネルの答えを表で見る窓。 */
export function DataViewDialog() {
  const id = st.dataView.value;
  const p = id ? st.layout.value.panels.find((x) => x.id === id) : null;
  const r = id ? st.results.value[id] : null;
  const a = useMemo(() => (p ? seenAnswer(p, r) : null), [p, r]);
  const [sort, setSort] = useState<[number, 1 | -1] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const view = useMemo(() => {
    const order = a ? a.rows.map((_r, i) => i) : [];
    if (a && sort) order.sort((i, j) => cmp(a.rows[i][sort[0]], a.rows[j][sort[0]]) * sort[1]);
    return order;
  }, [a, sort]);
  if (!p || !a) return null;
  const close = () => {
    st.dataView.value = null;
    setSort(null);
    setSelected(new Set());
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex h-[80vh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{panelTitle(p) || KIND_LABEL[p.kind]} のデータ</DialogTitle>
          <DialogDescription>{a.rows.length.toLocaleString("ja-JP")} 行{r?.base && p.kind !== "cross" ? `（全体 ${r.base.rows.length.toLocaleString("ja-JP")} 行から絞り込み）` : ""}{r?.answer?.cut ? "・結果が多いため一部のみ" : ""}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col">
          <ResultTable columns={a.columns} rows={a.rows} view={view} selected={selected} sort={sort} onSort={setSort}
            onSelect={(rows, add) => setSelected(new Set(add ? [...selected, ...rows] : rows))} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => savePanelCsv(p)}><DownloadIcon />CSV で保存</Button>
          <Button onClick={close}>閉じる</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 開いたときの案内。 */
export function SplashDialog() {
  const it = st.item.value;
  const text = st.layout.value.splash?.trim();
  if (!st.splashOpen.value || !it || !text || st.editing.value) return null;
  const close = () => { st.splashOpen.value = false; };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="dashSplash sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{it.title}</DialogTitle>
          <DialogDescription className="sr-only">開いたときの案内</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-auto text-sm whitespace-pre-wrap">{text}</div>
        <DialogFooter>
          <Button onClick={close} autoFocus>はじめる</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 行がないときの文字。 */
export function Empty({ p }: { p: Panel }) {
  return <Note className="panelEmpty m-auto text-center text-sm">{p.empty?.trim() || "データなし"}</Note>;
}
