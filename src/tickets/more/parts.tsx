// 計画・レポート・設定・詳細の続きで何度も使う部品: 札の並び（足す・外す）、チケットを探す欄、小さな印、入れて実行する窓。選ぶ欄と人・状態の印は ../parts.tsx。
import { useMemo, useState, type ReactNode } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Picker, type Choice } from "@/components/pick";
import { Note, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Priority, Row } from "../api";
import { PRIORITY_WORD, foldText, numberOf, wordsOf } from "../model";
import { PRIORITY_COLOR, PersonMark } from "../parts";
import * as st from "../state";
import { messageOf } from "./base";

/** 優先度の色の四角だけ（幅のない行に）。 */
export function PriorityDot({ value }: { value: Priority }) {
  return <span role="img" aria-label={`優先度 ${PRIORITY_WORD[value]}`} title={`優先度: ${PRIORITY_WORD[value]}`} className="size-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: PRIORITY_COLOR[value] }} />;
}
/** 担当の丸（いなければ点線の丸。幅のない行に）。 */
export function WhoDot({ user }: { user: string }) {
  return user ? <PersonMark user={user} /> : <span role="img" aria-label="担当なし" title="担当なし" className="size-5 shrink-0 rounded-full border border-dashed" />;
}

/** 札（外せる名前。チーム・人・ラベル・種類など）。 */
export function Chip({ children, onRemove, label, tone = "accent" }: { children: ReactNode; onRemove?: () => void; label?: string; tone?: "accent" | "muted" | "plain" }) {
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs", { accent: "bg-accent text-primary", muted: "bg-muted text-foreground", plain: "border bg-background text-foreground" }[tone], onRemove && "pr-1")}>
      {children}
      {onRemove ? <button type="button" className="rounded-sm p-0.5 hover:bg-foreground/10" aria-label={`${label ?? "この項目"}を外す`} title="外す" onClick={onRemove}><XIcon className="size-3" /></button> : null}
    </span>
  );
}

/** 押すと一覧が出て、選ぶと足される「＋ チーム」のような小さなボタン（語で絞れる）。 */
export function AddPick({ label, choices, onPick, disabled }: { label: string; choices: Choice[]; onPick: (value: string) => void; disabled?: boolean }) {
  return (
    <Picker label={label} choices={choices} value={[]} disabled={disabled} onChange={([v]) => { if (v !== undefined) onPick(v); }}>
      <Button type="button" variant="outline" size="xs"><PlusIcon />{label}</Button>
    </Picker>
  );
}

/** 選んだものを札で並べ、足す・外す（チーム・人・種類・状態など）。 */
export function ChipList({ values, choices, label, onChange, disabled, none }: { values: string[]; choices: Choice[]; label: string; onChange: (v: string[]) => void; disabled?: boolean; none?: string }) {
  const names = useMemo(() => new Map(choices.map((c) => [c.value, c.label])), [choices]);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {values.map((v) => <Chip key={v} label={names.get(v) ?? v} onRemove={disabled ? undefined : () => onChange(values.filter((x) => x !== v))}>{names.get(v) ?? v}</Chip>)}
      {!values.length && none ? <span className="text-xs text-muted-foreground">{none}</span> : null}
      {disabled ? null : <AddPick label={label} choices={choices.filter((c) => !values.includes(c.value))} onPick={(v) => onChange([...values, v])} />}
    </div>
  );
}

/** チケットを番号・題名で探して選ぶ欄。 */
export function TicketPick({ onPick, onNumber, except, project, placeholder = "番号か題名", label = "つなぐチケット" }: {
  onPick: (r: Row) => void; /** 一覧にない番号（前に完了したもの）を、番号のまま選ぶ。 */ onNumber?: (no: string) => void; except?: ReadonlySet<string>; project?: string; placeholder?: string; label?: string;
}) {
  const [word, setWord] = useState("");
  const [at, setAt] = useState(0);
  const words = wordsOf(word);
  const found = words.length ? st.rows.value.filter((r) => !except?.has(r.id) && words.every((w) => foldText(`${r.no} ${r.title}`).includes(w)))
    .sort((a, b) => Number(b.project === project) - Number(a.project === project) || Number(a.stateClass === "DONE") - Number(b.stateClass === "DONE") || b.activityAt - a.activityAt).slice(0, 8) : [];
  const pick = (r: Row) => { setWord(""); setAt(0); onPick(r); };
  const no = onNumber ? numberOf(word) : "";
  const other = no && !st.rows.value.some((r) => r.no === no) ? no : "";
  const pickNo = () => { setWord(""); setAt(0); onNumber?.(other); };
  return (
    <div className="relative min-w-0 flex-1">
      <Input className="h-7 text-xs" value={word} placeholder={placeholder} aria-label={label} onChange={(e) => { setWord(e.target.value); setAt(0); }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown") { e.preventDefault(); setAt(Math.min(at + 1, found.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setAt(Math.max(0, at - 1)); }
          if (e.key === "Enter" && (found[at] || other)) { e.preventDefault(); if (found[at]) pick(found[at]); else pickNo(); }
          if (e.key === "Escape" && word) { e.stopPropagation(); setWord(""); }
        }} />
      {words.length ? (
        <div role="listbox" aria-label="見つかったチケット" className="absolute inset-x-0 top-8 z-20 max-h-64 overflow-auto rounded-md border bg-popover p-1 text-xs shadow-md">
          {found.map((r, i) => (
            <button key={r.id} type="button" role="option" aria-selected={i === at} className={cn("flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-accent", i === at && "bg-accent")} onClick={() => pick(r)}>
              <span className="shrink-0 text-muted-foreground tabular-nums">{r.no}</span>
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{r.title}</span>
            </button>
          ))}
          {other ? <button type="button" role="option" aria-selected={!found.length} className="w-full rounded-sm px-2 py-1 text-left hover:bg-accent" onClick={pickNo}>{other}（一覧にないチケット）</button> : null}
          {found.length || other ? null : <Note className="px-2 py-1">当てはまるチケットなし（90 日より前に完了したものは番号で指定）</Note>}
        </div>
      ) : null}
    </div>
  );
}

/** 入れて実行する窓の共通の枠（失敗の理由は窓の中に。待っている間は押せない）。 */
export function ActDialog({ title, about, children, action, act, onClose, ready = true, danger, wide }: {
  title: string; about?: ReactNode; children?: ReactNode; action: string; act: () => Promise<unknown>; onClose: () => void; ready?: boolean; danger?: boolean; wide?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const go = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setWhy("");
    try {
      await act();
      onClose();
    } catch (e) {
      setWhy(messageOf(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent className={cn("max-h-[90vh] overflow-auto", wide && "sm:max-w-2xl")} {...(about ? {} : { "aria-describedby": undefined })}>
        <form className="contents" onSubmit={(e) => { e.preventDefault(); void go(); }}>
          <DialogHeader><DialogTitle>{title}</DialogTitle>{about ? <DialogDescription>{about}</DialogDescription> : null}</DialogHeader>
          {children}
          {why ? <Problem>{why}</Problem> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>取消</Button>
            <Button type="submit" variant={danger ? "destructive" : "default"} disabled={busy || !ready}>{busy ? <Spinner /> : null}{action}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
