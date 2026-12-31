// 表示の部品「空間・時空間の分析」「ネットワーク図」で共通の小さな部品（データがないとき・編集欄の 1 行）。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { CommitInput, Note, Notice } from "@/components/app";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { quoteName } from "../../sql/text";
import { status } from "../../core/esri";
import { msOfText, timeText } from "../../core/zone";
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
        <Note>{p.data ? `${what}の問いなし` : `${what}の元のデータなし`}{can ? (p.data ? "。データの記録をそのまま使用するか、「編集…」で問いを入力" : "。使用するデータを選択") : "（「編集」の「パネルの編集」で、元のデータを選択）"}</Note>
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
  // 読み直している間は前の答えのまま（図の位置・拡大を失わない）
  if (!r || (r.state === "running" && !r.answer)) return <div className="m-auto"><Spinner /></div>;
  if (r.state === "error" || r.state === "many") return <Notice tone="bad" className="m-1">{r.error}</Notice>;
  if (!r.answer) return <div className="m-auto"><Spinner /></div>;
  if (!r.answer.rows.length) return <Note className="m-auto text-center">{p.empty || "データなし"}</Note>;
  return null;
}

/** データを読み直すたびに変わる印（「更新」・自動更新。読んでいる間は前のまま。ほかのパネルの選択では変わらない）。 */
export function useReadMark(data: string): unknown {
  const now = st.dataResults.value[data];
  const last = useRef<unknown>(now);
  if (now?.state === "done") last.current = now;
  return last.current;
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

/**
 * 数の欄（Enter・欄を離れたときに確定。打っている途中の「1」「-」では変えない）。min・max の外は端の値に、数でなければ元の値に戻す。
 * 空にして確定すると onEmpty（なければ元の値に戻す）。value の null は空の欄。
 */
export function Num({ value, onChange, onEmpty, label, min = 0, max = Number.POSITIVE_INFINITY, step = "any", int = false, width = "w-20", placeholder }: {
  value: number | null; onChange: (v: number) => void; onEmpty?: () => void; label: string; min?: number; max?: number; step?: string; int?: boolean; width?: string; placeholder?: string;
}) {
  // 打っている途中の文字（null は打っていない）
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    setText(null);
    if (text.trim() === "") {
      if (value !== null) onEmpty?.();
      return;
    }
    const n = Number(text);
    if (!Number.isFinite(n)) return;
    const v = Math.min(max, Math.max(min, int ? Math.trunc(n) : n));
    if (v !== value) onChange(v);
  };
  return (
    <Input className={`h-7 ${width} text-xs`} type="number" min={min} max={Number.isFinite(max) ? max : undefined} step={step} value={text ?? (value === null ? "" : String(value))}
      aria-label={label} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); }} />
  );
}

/** 日時の欄（打っている途中は打ったまま。日時として読めたときに確定し、欄を離れると今の値の表示に戻る）。value は ms。 */
export function When({ value, onChange, label, width = "w-44" }: { value: number; onChange: (ms: number) => void; label: string; width?: string }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <Input type="datetime-local" className={`h-7 ${width} text-xs`} max="9999-12-31T23:59" value={text ?? timeText(value).replace(" ", "T").slice(0, 16)} aria-label={label}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        // 年を打っている途中（0002 年・0202 年）は日時とみなさない
        const at = v >= "1900" ? msOfText(`${v.replace("T", " ")}:00`) : null;
        if (at !== null) onChange(at);
      }} onBlur={() => setText(null)} />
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
