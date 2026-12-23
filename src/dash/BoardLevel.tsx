// ダッシュボードの題の横の機密区分の印（押すと、どの表でその区分になったか）と、設定の「機密区分」（作成者は上げるだけ）。
import { FieldRow } from "@/components/app";
import { LevelMark } from "@/app/LevelBand";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { current, findLevel, lineOf, shown, valueOf } from "../core/classification";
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
        {raised && raised.rank > (boardOwnLevel.value?.rank ?? -1) ? <p>作成者が「{raised.name}」に設定</p> : null}
        <p className="text-xs text-muted-foreground">使う表のうち、いちばん高い区分（1 件ごとの区分も含む）</p>
        <dl className="max-h-60 space-y-1 overflow-auto text-xs">
          {boardReasons.value.map(([x, names]) => (
            <div key={x.name} className="flex items-start gap-2"><dt className="shrink-0">{x.mark ? <LevelMark level={x} /> : x.name}</dt><dd className="pt-0.5">{names.join("・")}</dd></div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}

/** 「設定…」の機密区分の行（区分の設定がなければ出ない）。value は区分の符号か名前（"" は使う表のとおり）。 */
export function BoardLevelRow({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const levels = current.value.levels;
  if (!levels.length) return null;
  const own = boardOwnLevel.value;
  const higher = levels.filter((x) => x.rank > (own?.rank ?? -1));
  const now = findLevel(current.value, value);
  return (
    <FieldRow label="機密区分" note="使う表の区分より高くするときのみ選択（低くはできない）。画面の帯・一覧の印・保存するファイルに反映">
      <NativeSelect size="sm" value={now && higher.includes(now) ? valueOf(now) : ""} aria-label="機密区分" onChange={(e) => onChange(e.target.value)}>
        <NativeSelectOption value="">使う表のとおり{own ? `（${own.name}）` : ""}</NativeSelectOption>
        {higher.map((x) => <NativeSelectOption key={x.name} value={valueOf(x)}>{x.name}</NativeSelectOption>)}
      </NativeSelect>
    </FieldRow>
  );
}
