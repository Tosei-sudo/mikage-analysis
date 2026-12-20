// 表示の部品「空間・時空間の分析」「ネットワーク図」で共通の小さな部品（データがないとき・編集欄の 1 行）。
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { CommitInput, Note, Notice } from "@/components/app";
import { Spinner } from "@/components/ui/spinner";
import { quoteName } from "../../sql/text";
import { status } from "../../core/esri.js";
import type { Panel } from "../model";
import * as st from "../state";

/** データの記録をそのまま読む問い。 */
export const recordsText = (data: string) => `SELECT * FROM ${quoteName(data)}`;

/**
 * パネルのデータの答えを待つ・ないときの言葉（答えがあれば null）。編集中でデータがなければ、データを選ぶボタン
 * （ダッシュボードのデータの記録をそのまま使う）。
 */
export function waitData(p: Panel, r: st.PanelResult | undefined, what: string): ReactNode | null {
  if (!p.data || !p.text.trim()) {
    // 元のデータだけ選んで問いが空（「編集…」の「元」）: そのデータの記録をそのまま使うボタン
    const names = p.data ? [p.data] : st.layout.value.data.map((d) => d.name);
    const can = st.editing.value && st.canEdit.value;
    return (
      <div className="m-auto flex max-w-md flex-col items-center gap-2 px-2 text-center">
        <Note>{p.data ? `${what}の問いなし` : `${what}の元のデータなし`}{can ? (p.data ? "。データの記録をそのまま使うか、「編集…」で問いを書く" : "。使うデータを選ぶ") : "（「編集」の「パネルの編集」で、元のデータを選ぶ）"}</Note>
        {can && names.length ? (
          <div className="flex flex-wrap justify-center gap-1">
            {names.map((n) => (
              <Button key={n} variant="outline" size="xs" className="pickData" onClick={() => st.putPanel({ ...p, data: n, text: recordsText(n), build: null })}>データ「{n}」</Button>
            ))}
          </div>
        ) : can ? <Note>先に上の「データ…」でデータを追加</Note> : null}
      </div>
    );
  }
  if (!r || r.state === "running") return <div className="m-auto"><Spinner /></div>;
  if (r.state === "error" || r.state === "many") return <Notice tone="bad" className="m-1">{r.error}</Notice>;
  if (!r.answer) return <div className="m-auto"><Spinner /></div>;
  return null;
}

/** 編集欄の 1 行（見出しと中身。ViewFields の「部品」と同じ並び）。 */
export function Row({ label, children, note }: { label: string; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex flex-col py-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">{label}</span>
        {children}
      </div>
      {note ? <Note className="pl-[6rem]">{note}</Note> : null}
    </div>
  );
}

/** 選ぶ欄（none: 空の選択肢の言葉）。 */
export function Choose({ value, options, onChange, label, none }: { value: string; options: [string, string][]; onChange: (v: string) => void; label: string; none?: string }) {
  const known = options.some(([k]) => k === value) || (none !== undefined && value === "");
  return (
    <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      {none !== undefined ? <NativeSelectOption value="">{none}</NativeSelectOption> : null}
      {!known ? <NativeSelectOption value={value}>（なし: {value}）</NativeSelectOption> : null}
      {options.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/** 数の欄（確定したとき: Enter・欄を離れたとき）。 */
export function Num({ value, onChange, label, min = 0, step = "any", width = "w-20" }: { value: number; onChange: (v: number) => void; label: string; min?: number; step?: string; width?: string }) {
  return (
    <CommitInput className={`h-7 ${width} text-xs`} type="number" min={min} step={step} value={String(value)} aria-label={label}
      onCommit={(t) => { const v = Number(t); if (t.trim() !== "" && Number.isFinite(v) && v >= min) onChange(v); }} />
  );
}

/** 文字の欄（確定したとき）。 */
export function Words({ value, onChange, label, width = "w-48" }: { value: string; onChange: (v: string) => void; label: string; width?: string }) {
  return <CommitInput className={`h-7 ${width} text-xs`} value={value} aria-label={label} onCommit={onChange} />;
}

/** 列の選択肢。 */
export const columnOptions = (columns: string[]): [string, string][] => columns.filter((c) => !/^SHAPE$/i.test(c)).map((c) => [c, c]);

/** 押して選ぶ（同じものをもう一度押すと外す。Ctrl・Shift で足す）。rows が空なら言うだけ。 */
export function useChoose(p: Panel, r: st.PanelResult | undefined) {
  const [active, setActive] = useState<string | null>(null);
  const own = st.selections.value.find((x) => x.panel === p.id);
  // 選択が外れた（解除・Esc・ほかのパネル）: 印も外す
  useEffect(() => { if (!own) setActive(null); }, [own]);
  const choose = (key: string, rows: number[], label: string, add: boolean) => {
    if (!add && active === key && own) {
      st.clearSelection(p.id);
      setActive(null);
      return;
    }
    if (!rows.length) {
      status("該当する行なし", "warn");
      return;
    }
    if (!r?.dims?.length) {
      status("このデータでは選択不可（データの ID の列なし）", "warn");
      return;
    }
    st.selectRowsAs(p, rows, label, add);
    setActive(add ? null : key);
  };
  return { active: own ? active : null, choose };
}
