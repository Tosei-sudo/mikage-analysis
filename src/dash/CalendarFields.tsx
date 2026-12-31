// カレンダーのパネルの編集（見え方・パネルの問いのレイヤーの列）と、レイヤーの列の欄・「予定のカレンダー」の窓。
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, FieldRow, Note } from "@/components/app";
import { tables } from "../ui/sql/state";
import { CAL_PRESETS, CAL_VIEWS, PICK_COLORS, type CalCols, type CalView, guessCols, newCalendar } from "./calendar";
import type { Panel } from "./model";
import { calendarAddOpen } from "./opens";
import * as st from "./state";

function ColumnPick({ value, columns, onChange, none, label, extra = [] }: {
  value: string; columns: string[]; onChange: (v: string) => void; none: string; label: string; extra?: [string, string][];
}) {
  const known = new Set([...columns, ...extra.map(([k]) => k), ""]);
  return (
    <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{none}</NativeSelectOption>
      {extra.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
      {!known.has(value) ? <NativeSelectOption value={value}>{value}（結果になし）</NativeSelectOption> : null}
      {columns.filter((c) => !/^SHAPE$/i.test(c)).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/**
 * 予定の列（始まり・終わり・題・色・色分け）。columns は今の答えの列（なければ選べる列なし: 見当で動く）。
 * labelWidth はレイヤーの欄の中で狭くするとき。
 */
export function CalColsFields({ cols, onChange, columns, rows = [], labelWidth }: {
  cols: CalCols; onChange: (cols: CalCols) => void; columns: string[]; rows?: unknown[][]; labelWidth?: string;
}) {
  const put = (patch: Partial<CalCols>) => onChange({ ...cols, ...patch });
  const g = columns.length ? guessCols(columns, rows) : null;
  const guessed = (c: string) => (g && c ? `推定（${c}）` : "推定（結果の列から）");
  const titleCol = /^\{([^{}]+)\}$/.exec(cols.title)?.[1] ?? "";
  return (
    <>
      <FieldRow label="開始" labelWidth={labelWidth} note={g && !g.start && !cols.start ? "日時の列なし（「試しに実行」で列を取得するか、問いに日時の列を追加）" : undefined}>
        <ColumnPick value={cols.start} columns={columns} label="開始の列" none={guessed(g?.start ?? "")} onChange={(start) => put({ start })} />
        <span className="text-xs text-muted-foreground">〜</span>
        <ColumnPick value={cols.end} columns={columns} label="終了の列" none={guessed(g?.end ?? "") + (g && !g.end ? "：なし" : "")} extra={[["-", "なし（時点の予定）"]]} onChange={(end) => put({ end })} />
      </FieldRow>
      <FieldRow label="題" labelWidth={labelWidth} note="{列名} で値を差し込み（例: {SAT_NAME} の障害）。空欄なら推定した列">
        <Input className="h-7 w-56 text-xs" value={cols.title} aria-label="予定の題" placeholder={g?.title ? `{${g.title}}` : ""} onChange={(e) => put({ title: e.target.value })} />
        {columns.length ? (
          <NativeSelect size="sm" value={titleCol} aria-label="題の列" onChange={(e) => put({ title: e.target.value ? `{${e.target.value}}` : "" })}>
            <NativeSelectOption value="">列から…</NativeSelectOption>
            {columns.filter((c) => !/^SHAPE$/i.test(c)).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
          </NativeSelect>
        ) : null}
      </FieldRow>
      <FieldRow label="色" labelWidth={labelWidth}>
        <NativeSelect size="sm" value={cols.color} aria-label="レイヤーの色" onChange={(e) => put({ color: e.target.value })}>
          {PICK_COLORS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          {cols.color && !PICK_COLORS.some(([k]) => k === cols.color) ? <NativeSelectOption value={cols.color}>{cols.color}</NativeSelectOption> : null}
        </NativeSelect>
        {cols.color ? <span className="inline-block size-3 rounded-full" style={{ background: cols.color }} /> : null}
        <ColumnPick value={cols.by} columns={columns} label="色分けの列" none="色分けなし" onChange={(by) => put({ by })} />
      </FieldRow>
    </>
  );
}

/** カレンダーのパネルの決め方（見え方・パネルの問いのレイヤー）。 */
export function CalendarFields({ p, set, columns, rows }: { p: Panel; set: (patch: Partial<Panel>) => void; columns: string[]; rows: unknown[][] }) {
  const c = p.calendar ?? newCalendar();
  const put = (patch: Partial<typeof c>) => set({ calendar: { ...c, ...patch } });
  return (
    <>
      <FieldRow label="表示方法" note="閲覧者がパネルの上の「月・週・日」で切り替え可能。日付を押すとその日を表示">
        <NativeSelect size="sm" value={c.view} aria-label="初期の表示" onChange={(e) => put({ view: e.target.value as CalView })}>
          {CAL_VIEWS.map(([k, l]) => <NativeSelectOption key={k} value={k}>初期の表示: {l}</NativeSelectOption>)}
        </NativeSelect>
        <NativeSelect size="sm" value={String(c.weekStart)} aria-label="週の開始" onChange={(e) => put({ weekStart: e.target.value === "1" ? 1 : 0 })}>
          <NativeSelectOption value="0">週の開始: 日曜</NativeSelectOption>
          <NativeSelectOption value="1">週の開始: 月曜</NativeSelectOption>
        </NativeSelect>
      </FieldRow>
      <FieldRow label="" note="上の欄の期間を、このカレンダーの月・週・日に合わせる（月を切り替えると、表・グラフもその月に変更）。カレンダー自体は上の欄の期間で絞り込まない">
        <Check checked={Boolean(c.drive)} onChange={(v) => put({ drive: v || undefined })}>表示中の期間で他のパネルを絞り込む</Check>
      </FieldRow>
      <section className="calMain flex flex-col gap-0.5 rounded-md border p-2" aria-label="パネルの問いのレイヤー">
        <FieldRow label="レイヤー" labelWidth="4.5rem" note="パネルの問いの予定（重ねるレイヤーはこの下）">
          <Input className="h-7 w-48 text-xs" value={c.name} aria-label="パネルの問いのレイヤーの名前" placeholder={p.title || "予定"} onChange={(e) => put({ name: e.target.value })} />
          <Check checked={!c.hidden} onChange={(v) => put({ hidden: v ? undefined : true })}>最初から表示</Check>
        </FieldRow>
        <CalColsFields cols={c} columns={columns} rows={rows} labelWidth="4.5rem" onChange={(cols) => put(cols)} />
      </section>
    </>
  );
}

/** 「パネルを追加 ▸ MIKAGE ▸ 予定のカレンダー」: 重ねる MIKAGE の表を選ぶ。 */
export function CalendarAddDialog() {
  const open = calendarAddOpen.value;
  const known = new Set(tables.value.map((t) => t.kind));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setPicked(new Set(CAL_PRESETS.filter((x) => x.shown && known.has(x.table)).map((x) => x.id)));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  const close = () => { calendarAddOpen.value = false; };
  const toggle = (id: string, v: boolean) => setPicked((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n; });
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>予定のカレンダー</DialogTitle>
          <DialogDescription>重ねる MIKAGE の表（レイヤー）を選択。閲覧者はパネル内のチェックで表示・非表示を切り替え</DialogDescription>
        </DialogHeader>
        <div id="calendarPresets" className="flex flex-col gap-1.5">
          {CAL_PRESETS.map((x) => {
            const ok = known.has(x.table);
            return (
              <Check key={x.id} id={`calPreset-${x.id}`} checked={ok && picked.has(x.id)} disabled={!ok} onChange={(v) => toggle(x.id, v)}
                title={ok ? x.hint : "設定ファイルにこの表なし"}>
                <span className="flex flex-col">
                  <span>{x.label}</span>
                  <span className="text-xs text-muted-foreground">{ok ? x.hint : "設定ファイルにこの表なし"}</span>
                </span>
              </Check>
            );
          })}
        </div>
        <Note>表ごとにデータ（記録 1 件が 1 行）を追加し、予定を押すとその記録を選択（同じデータの他のパネルを絞り込み・強調）</Note>
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button id="calendarAdd" disabled={!picked.size || busy} onClick={async () => {
            setBusy(true);
            try { await st.addCalendar([...picked]); } finally { setBusy(false); close(); }
          }}>追加</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
