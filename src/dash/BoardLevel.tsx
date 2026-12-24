// ダッシュボードの題の横の機密区分の印（押すと、どの表でその区分になったか）と、設定の「機密区分」（作成者は上げる・足すだけ）。
import { Check, FieldRow } from "@/components/app";
import { LevelMark } from "@/app/LevelBand";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { adds, categoriesOf, current, findLevel, join, lineOf, shown, split, valueOf } from "../core/classification";
import { boardLevel, boardOwnLevel, boardRaised, boardReasons } from "./used";

export function BoardLevel() {
  const level = boardLevel.value;
  if (!shown(level)) return null;
  const raised = boardRaised.value;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" id="dashLevel" className="shrink-0 cursor-pointer leading-none" aria-label={`機密区分 ${level.name} の理由`}><LevelMark level={level} /></button>
      </PopoverTrigger>
      <PopoverContent align="start" className="levelWhy w-80 space-y-1.5 text-sm">
        <p className="font-semibold">{lineOf(level)}</p>
        {raised && adds(raised, boardOwnLevel.value) ? <p>作成者が「{raised.name}」に設定</p> : null}
        <p className="text-xs text-muted-foreground">使う表のうちいちばん高いレベルに、情報の種類をすべて（1 件ごとの区分も含む）</p>
        <dl className="max-h-60 space-y-1 overflow-auto text-xs">
          {boardReasons.value.map(([x, names]) => (
            <div key={x.name} className="flex items-start gap-2"><dt className="shrink-0">{x.mark ? <LevelMark level={x} /> : x.name}</dt><dd className="pt-0.5">{names.join("・")}</dd></div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}

/**
 * 「設定…」の機密区分の行（区分の設定がなければ出ない）。value は レベル//情報の種類,情報の種類（符号か名前。"" は使う表のとおり。
 * 情報の種類だけを足すときは、レベルは空）。
 */
export function BoardLevelRow({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const levels = current.value.levels;
  if (!levels.length) return null;
  const own = boardOwnLevel.value;
  const higher = levels.filter((x) => x.rank > (own?.rank ?? -1));
  const [said, kinds] = split(value);
  const now = findLevel(current.value, said);
  const level = now && higher.includes(now) ? valueOf(now) : "";
  const there = new Set(own?.categories.map((c) => c.name));
  const added = new Set(categoriesOf(current.value, kinds).map((c) => c.name));
  const categories = categoriesOf(current.value, [...current.value.categories.map((c) => c.name), ...there, ...added].join(","));
  const change = (to: string, names: Set<string>) => onChange(join(to, categories.filter((c) => names.has(c.name) && !there.has(c.name)).map(valueOf).join(",")));
  return (
    <FieldRow label="機密区分" note="使う表の区分より高くする・情報の種類を足すときのみ選択（低くする・外すことはできない）。画面の帯・一覧の印・保存するファイルに反映">
      <NativeSelect size="sm" value={level} aria-label="機密区分" onChange={(e) => change(e.target.value, added)}>
        <NativeSelectOption value="">使う表のとおり{own ? `（${own.level.name}）` : ""}</NativeSelectOption>
        {higher.map((x) => <NativeSelectOption key={x.name} value={valueOf(x)}>{x.name}</NativeSelectOption>)}
      </NativeSelect>
      {categories.map((c) => (
        <Check key={c.name} checked={there.has(c.name) || added.has(c.name)} disabled={there.has(c.name)} className="text-xs"
          onChange={(on) => change(level, new Set(on ? [...added, c.name] : [...added].filter((x) => x !== c.name)))}>{c.name}</Check>
      ))}
    </FieldRow>
  );
}
