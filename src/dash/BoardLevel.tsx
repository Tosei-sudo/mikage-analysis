// ダッシュボードの題の横の機密区分の印（押すと、どの表でその区分になったか）と、設定の「機密区分」（作成者は上げる・足すだけ）。
// 表示の上限（core/limit.ts）の「秘密まで表示」と、設定の「表示の上限」。除いた件数は、編集する人の設定の窓にだけ出す。
import { Check, FieldRow } from "@/components/app";
import { LevelMark } from "@/app/LevelBand";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { adds, categoriesOf, current, findLevel, join, lineOf, shown, split, valueOf } from "../core/classification";
import { type Cap, hiddenBy, limit, limitOf } from "../core/limit";
import { inputState } from "./input-api";
import { KIND_LABEL } from "./model";
import { panelTitle } from "./PanelExtras";
import * as st from "./state";
import { boardLevel, boardOwnLevel, boardRaised, boardReasons, boardTables, hiddenUnder } from "./used";
import { viewState } from "./views";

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
        <p className="text-xs text-muted-foreground">使用する表の最も高いレベルと、すべての情報の種類（1 件ごとの区分も含む）</p>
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
    <FieldRow label="機密区分" note="使用する表の区分より高くする場合と、情報の種類を追加する場合のみ選択（低くすること・除外は不可）。画面の帯・一覧の印・保存するファイルに反映">
      <NativeSelect size="sm" value={level} aria-label="機密区分" onChange={(e) => change(e.target.value, added)}>
        <NativeSelectOption value="">使用する表に従う{own ? `（${own.level.name}）` : ""}</NativeSelectOption>
        {higher.map((x) => <NativeSelectOption key={x.name} value={valueOf(x)}>{x.name}</NativeSelectOption>)}
      </NativeSelect>
      {categories.map((c) => (
        <Check key={c.name} checked={there.has(c.name) || added.has(c.name)} disabled={there.has(c.name)} className="text-xs"
          onChange={(on) => change(level, new Set(on ? [...added, c.name] : [...added].filter((x) => x !== c.name)))}>{c.name}</Check>
      ))}
    </FieldRow>
  );
}

/** 題の横の「秘密まで表示」（上限のあるダッシュボードだけ。除いたものがあるか・件数は言わない）。 */
export function BoardLimit() {
  const x = limit.value;
  if (!x) return null;
  return (
    <span id="dashLimit" className={cn("shrink-0 rounded border px-1.5 py-0.5 text-[11px] leading-none whitespace-nowrap", x.problem ? "border-destructive text-destructive" : "text-muted-foreground")}
      title={x.problem || `表示の上限: ${x.name}。上限を超えるデータは、このダッシュボードでは非表示`}>
      {x.problem ? "表示の上限を判定不可" : `${x.level}まで表示`}
    </span>
  );
}

/** 「設定…」の表示の上限の行（区分の設定がなく、上限も決めていなければ出ない）。 */
export function BoardCapRow({ value, onChange }: { value: Cap | undefined; onChange: (v: Cap | undefined) => void }) {
  const { levels, categories } = current.value;
  if (!levels.length && !value) return null;
  const now = value ? findLevel(current.value, value.level) : null;
  const allowed = value?.categories ? new Set(categoriesOf(current.value, value.categories.join(",")).map((c) => c.name)) : null;
  const allow = (name: string, on: boolean) => {
    const next = categories.filter((c) => (c.name === name ? on : !allowed || allowed.has(c.name)));
    onChange({ level: value!.level, ...(next.length < categories.length ? { categories: next.map(valueOf) } : {}) });
  };
  return (
    <FieldRow label="表示の上限" note="上限を超えるデータを、集計・グラフ・地図・書き出しの前に 1 件ごとに除外。画面上の除外のみで、アクセス制御ではない（ArcGIS の権限があれば、「SQL・地図」の画面では表示可能）">
      <NativeSelect size="sm" value={value ? (now ? valueOf(now) : value.level) : ""} aria-label="表示の上限" onChange={(e) => onChange(e.target.value ? { ...value, level: e.target.value } : undefined)}>
        <NativeSelectOption value="">なし</NativeSelectOption>
        {value && !now ? <NativeSelectOption value={value.level}>（設定ファイルにない区分: {value.level || "不明"}）</NativeSelectOption> : null}
        {levels.map((x) => <NativeSelectOption key={x.name} value={valueOf(x)}>{x.name}まで</NativeSelectOption>)}
      </NativeSelect>
      {value && categories.length ? (
        <div className="capKinds flex w-full flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs text-muted-foreground">表示を許可する情報の種類</span>
          {categories.map((c) => <Check key={c.name} checked={!allowed || allowed.has(c.name)} className="text-xs" onChange={(on) => allow(c.name, on)}>{c.name}</Check>)}
        </div>
      ) : null}
      {value ? <HiddenList cap={value} /> : null}
    </FieldRow>
  );
}

/** この上限で出なくなるもの（編集する人にだけ。1 件ごとの数は、このダッシュボードが読んだ行のうち）。 */
function HiddenList({ cap }: { cap: Cap }) {
  const x = limitOf(current.value, cap);
  const parts = st.layout.value.panels.flatMap((p) => {
    const state = p.kind === "input" ? inputState.value?.parts[p.input?.part ?? ""] : p.kind === "view" ? viewState.value?.parts[p.view?.part ?? ""] : undefined;
    return hiddenUnder(x, p, state) ? [panelTitle(p) || KIND_LABEL[p.kind]] : [];
  });
  const tables = hiddenBy(x, boardTables.value);
  return (
    <div className="capHidden w-full space-y-1 rounded-md border bg-muted/40 px-2.5 py-2 text-xs">
      {x.problem ? <p className="text-destructive">{x.problem}（どのデータも表示なし）</p> : (
        <>
          <p className="font-medium">この上限で非表示になるデータ</p>
          {!tables.length && !parts.length ? <p className="text-muted-foreground">なし（読み込んだデータはすべて上限以内）</p> : null}
          {tables.length ? (
            <ul className="space-y-1">
              {tables.map((h) => (
                <li key={h.name} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span title={h.name}>{h.title}</span>
                  {h.level ? <LevelMark level={h.level} /> : null}
                  <span className="ml-auto shrink-0 tabular-nums">{h.whole ? "表ごと" : `読み込んだ ${h.total.toLocaleString("ja-JP")} 件のうち ${h.over.toLocaleString("ja-JP")} 件`}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {parts.length ? <p>「表示なし」になるパネル: {parts.join("・")}</p> : null}
        </>
      )}
      <p className="text-muted-foreground">件数は編集者のみに表示</p>
    </div>
  );
}
