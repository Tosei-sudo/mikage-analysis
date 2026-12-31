// 選ぶ欄（検索つきの一覧）: 押すと候補が出て、上下と Enter でも選べる。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { foldText, wordsOf } from "@/core/words";
import { cn } from "@/lib/utils";

export interface Choice {
  value: string;
  label: string;
  /** 名前の代わりに出すもの（札・印）。 */
  show?: ReactNode;
  /** 検索で当てる言葉（名前のほかに）。 */
  words?: string;
  /** まとまりの見出し（同じものを続けて並べる）。 */
  group?: string;
}

/** 一度に出す候補の数（個体のように多いものは、検索で絞る）。 */
const MOST = 200;

/** 選ぶ一覧（9 個より多いか search なら検索の欄つき）。multi は印を付けて複数。 */
export function PickList({ choices, value, multi, onChange, search, label }: {
  choices: Choice[]; value: string[]; multi?: boolean; onChange: (v: string[]) => void; search?: boolean; label: string;
}) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const found = useMemo(() => {
    const words = wordsOf(q);
    return choices.filter((c) => { const t = foldText(`${c.label} ${c.words ?? ""}`); return words.every((w) => t.includes(w)); });
  }, [choices, q]);
  const list = found.slice(0, MOST);
  const pick = (c: Choice | undefined) => {
    if (!c) return;
    onChange(multi ? (value.includes(c.value) ? value.filter((v) => v !== c.value) : [...value, c.value]) : [c.value]);
  };
  useEffect(() => { box.current?.querySelector(`[data-at="${at}"]`)?.scrollIntoView({ block: "nearest" }); }, [at]);
  const wide = search ?? choices.length > 9;
  return (
    <div onKeyDown={(e) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setAt((n) => Math.max(0, Math.min(list.length - 1, n + (e.key === "ArrowDown" ? 1 : -1))));
      } else if (e.key === "Enter") {
        e.preventDefault();
        pick(list[at]);
      }
    }}>
      {wide ? <Input autoFocus className="mb-1 h-7 text-xs" placeholder="検索" aria-label={`${label}を検索`} value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} /> : null}
      <div ref={box} role="listbox" aria-label={label} aria-multiselectable={multi || undefined} tabIndex={wide ? -1 : 0} className="max-h-72 overflow-auto outline-none" autoFocus={!wide}>
        {list.map((c, i) => (
          <div key={c.value} role="presentation">
            {c.group && c.group !== list[i - 1]?.group ? <div className="px-2 pt-1.5 pb-0.5 text-[11px] font-semibold text-muted-foreground">{c.group}</div> : null}
            <button type="button" role="option" aria-selected={value.includes(c.value)} tabIndex={-1} data-at={i} onMouseEnter={() => setAt(i)} onClick={() => pick(c)}
              className={cn("flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm", i === at && "bg-accent text-accent-foreground")}>
              <CheckIcon className={cn("size-3.5 shrink-0", !value.includes(c.value) && "invisible")} />
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{c.show ?? c.label}</span>
            </button>
          </div>
        ))}
        {found.length > MOST ? <div className="px-2 py-1.5 text-center text-xs text-muted-foreground">ほか {found.length - MOST} 件（検索で絞り込み）</div> : null}
        {list.length ? null : <div className="px-2 py-3 text-center text-xs text-muted-foreground">該当なし</div>}
      </div>
    </div>
  );
}

/** 押すと一覧が出る欄。children がなければ、選んだものを欄の形で。 */
export function Picker({ label, choices, value, multi, onChange, search, disabled, children, none = "なし", className, size, wide }: {
  label: string; choices: Choice[]; value: string[]; multi?: boolean; onChange: (v: string[]) => void; search?: boolean; disabled?: boolean;
  children?: ReactNode; none?: string; className?: string; size?: "sm" | "default";
  /** 候補の名前が長い（分類の道筋など）。 */
  wide?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const now = value.map((v) => choices.find((c) => c.value === v)).filter((c): c is Choice => Boolean(c));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {children ?? (
          <Button type="button" variant="outline" size={size === "sm" ? "sm" : "default"} aria-label={label} className={cn("min-w-0 justify-between gap-1 font-normal", className)}>
            <span className="flex min-w-0 items-center gap-1 overflow-hidden text-ellipsis whitespace-nowrap">
              {now.length ? now.map((c, i) => <span key={c.value} className="overflow-hidden text-ellipsis">{c.show ?? c.label}{!c.show && i < now.length - 1 ? "・" : ""}</span>) : <span className="text-muted-foreground">{none}</span>}
            </span>
            <ChevronDownIcon className="size-3.5 opacity-50" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className={cn("p-1.5", wide ? "w-96" : "w-64")}>
        <PickList label={label} choices={choices} value={value} multi={multi} search={search} onChange={(v) => { onChange(v); if (!multi) setOpen(false); }} />
      </PopoverContent>
    </Popover>
  );
}
