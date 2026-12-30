// 1 件ごとの機密区分を選ぶ欄（チケット・ナレッジの記事）と、区分の印。
import { useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Check, Note } from "@/components/app";
import { cn } from "@/lib/utils";
import { type Level, type Marking, adds, current, highest, levelNamed, levelOfTable, marking, markingValue, shown } from "../core/classification";
import { LevelMark } from "./LevelBand";

/**
 * 機密区分を選ぶ欄: レベル 1 つと情報の種類いくつでも。出すのは、いつでも付くもの（表 table の区分と、floor: つながるものの区分）から、
 * 上限（top）まで。floorWord は「より下は選択不可」と言うときの、いつでも付くものの言い方。
 * 決めたとき（種類がなければレベルを押したとき）か、変えて閉じたときに 1 度だけ伝える（表の区分のままなら ""）。Esc は取り消し。
 */
export function LevelPick({ table, value, floor = "", floorWord = "表", top = null, onChange, disabled, children, className }: {
  table: string; value: string; floor?: string; floorWord?: string; top?: Level | null; onChange: (v: string) => void; disabled?: boolean; children?: ReactNode; className?: string;
}) {
  const c = current.value;
  const base = levelOfTable(c, table);
  const least = highest([base, levelNamed(c, floor)]);
  const now = highest([least, levelNamed(c, value)]);
  const [draft, setDraft] = useState<Marking | null>(null);
  const v = draft ?? now;
  const levels = c.levels.filter((x) => x.rank >= (least?.rank ?? 0) && (!top || x.rank <= Math.max(top.rank, now?.rank ?? 0)));
  const kinds = [...c.categories, ...(v?.categories ?? []).filter((x) => !c.categories.some((y) => y.name === x.name))];
  const held = (name: string) => Boolean(least?.categories.some((x) => x.name === name));
  const has = (name: string) => Boolean(v?.categories.some((x) => x.name === name));
  const decide = (next: Marking) => {
    setDraft(null);
    onChange(adds(next, base) ? markingValue(next) : "");
  };
  const pick = (level: Level) => {
    const next = marking(level, v?.categories ?? []);
    if (kinds.length) setDraft(next);
    else decide(next);
  };
  return (
    <Popover open={draft !== null} onOpenChange={(on) => { if (on) setDraft(now ?? marking(c.levels[0])); else if (draft && draft.name !== now?.name) decide(draft); else setDraft(null); }}>
      <PopoverTrigger asChild disabled={disabled}>
        {children ?? (
          <Button type="button" variant="outline" aria-label="機密区分" className={cn("min-w-0 justify-between gap-1 font-normal", className)}>
            <LevelText level={now} /><ChevronDownIcon className="size-3.5 opacity-50" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-64 flex-col gap-2 p-2" onEscapeKeyDown={(e) => { e.preventDefault(); setDraft(null); }}>
        <div role="radiogroup" aria-label="機密区分のレベル" className="flex flex-col gap-0.5">
          {levels.map((x) => (
            <button key={x.name} type="button" role="radio" aria-checked={x.name === v?.level.name} title={x.note || undefined} onClick={() => pick(x)}
              className={cn("flex items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-accent", x.name === v?.level.name && "bg-accent font-semibold")}>
              <span aria-hidden className="size-2.5 shrink-0 rounded-full border" style={{ backgroundColor: x.color }} />{x.name}
            </button>
          ))}
        </div>
        {kinds.length ? (
          <fieldset aria-label="情報の種類" className="flex flex-wrap gap-x-3 gap-y-1 border-t px-2 pt-2">
            <legend className="sr-only">情報の種類</legend>
            {kinds.map((x) => (
              <Check key={x.name} checked={has(x.name)} disabled={held(x.name)} className="text-xs"
                onChange={(on) => { if (v) setDraft(marking(v.level, on ? highest([v, marking(v.level, [x])])!.categories : v.categories.filter((y) => y.name !== x.name))); }}>{x.name}</Check>
            ))}
          </fieldset>
        ) : null}
        <Note className="px-2 text-xs">{[least?.name ? `${floorWord}の区分「${least.name}」より下は選択不可` : "", top ? `プロジェクトの上限は「${top.name}」` : ""].filter(Boolean).join("。")}</Note>
        {kinds.length ? <Button size="sm" className="self-end" onClick={() => { if (v) decide(v); }}>決定</Button> : null}
      </PopoverContent>
    </Popover>
  );
}

/** 区分を印で（印のない区分は名前だけ）。 */
export function LevelText({ level }: { level: Marking | null }) {
  const name = level?.name ?? "なし";
  return shown(level) ? <LevelMark level={level} className="max-w-full overflow-hidden text-ellipsis" /> : <span className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{name}</span>;
}
