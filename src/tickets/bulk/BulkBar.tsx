// まとめて編集の帯（一覧で印を付けたとき）: 変える項目を選んで並べ、「適用」で一度に送る。断られたものは理由を出し、印を残す。
import { useState, type ReactNode } from "react";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Picker } from "@/components/pick";
import { Problem } from "@/components/app";
import type { Priority, TicketSet } from "../api";
import { PRIORITY_WORD, dayEnd, foldText, shortDay } from "../model";
import { messageOf, refusedWords, saveMany, say } from "../more/base";
import { Chip } from "../more/parts";
import { DayInput, OptionPick, PastDue, PersonPick, PlanPick, priorityChoices } from "../parts";
import { isHidden } from "../fields/CustomFields";
import { LevelPick, leveled, levelOfRow } from "../levels";
import * as st from "../state";

const STEP = 500;

/** 完了にするチケットに、終わっていないサブチケットが残っていれば確かめる（いっしょに完了にするものは数えない）。 */
async function sureDone(ids: string[], set: TicketSet): Promise<boolean> {
  if (st.optionOf(set.state ?? "")?.stateClass !== "DONE") return true;
  const left = st.openChildren(ids).filter((r) => st.rowOf(r.parent)?.stateClass !== "DONE");
  if (!left.length) return true;
  const of = new Set(left.map((r) => r.parent)).size;
  return st.sure("未完了のサブチケットあり", `選んだチケットのうち ${of} 件に、未完了のサブチケットが合わせて ${left.length} 件残っている。このまま完了にする`, "完了にする");
}

/** onDone: 終わったら印を外す。 */
export function BulkBar({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const [set, setSet] = useState<TicketSet>({});
  const [plus, setPlus] = useState<string[]>([]);
  const [minus, setMinus] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [why, setWhy] = useState("");
  const rows = ids.map(st.rowOf).filter((r) => r !== undefined);
  const projects = [...new Set(rows.map((r) => r.project))];
  const one = projects.length === 1 ? projects[0] : "";
  if (!ids.length) return null;

  const put = (part: TicketSet) => { setWhy(""); setSet((x) => ({ ...x, ...part })); };
  const drop = (k: keyof TicketSet) => setSet(({ [k]: _, ...rest }) => rest);
  // 選び直して別のプロジェクトのものが混ざったら、プロジェクトごとの項目は送らない
  const own = ["state", "kind", "part", "sprint", "release"] as const;
  const send = one ? set : Object.fromEntries(Object.entries(set).filter(([k]) => !(own as readonly string[]).includes(k))) as TicketSet;
  const chips: [string, string, () => void][] = [];
  const say1 = (k: keyof TicketSet, label: string, word: string) => { if (k in send) chips.push([k, `${label}: ${word || "なし"}`, () => drop(k)]); };
  say1("state", "状態", st.optionOf(set.state ?? "")?.name ?? "");
  say1("assignee", "担当", set.assignee ? st.nameOf(set.assignee) : "");
  say1("priority", "優先度", set.priority ? PRIORITY_WORD[set.priority] : "");
  say1("due", "期限", set.due ? shortDay(set.due, st.now.value) : "");
  say1("level", "機密区分", set.level === undefined ? "" : levelOfRow({ level: set.level })?.name ?? "");
  say1("kind", "種類", st.optionOf(set.kind ?? "")?.name ?? "");
  say1("part", "部品", st.optionOf(set.part ?? "")?.name ?? "");
  say1("sprint", "スプリント", st.planOf(set.sprint ?? "")?.name ?? "");
  say1("release", "リリース", st.planOf(set.release ?? "")?.name ?? "");
  for (const x of plus) chips.push([`+${x}`, `ラベル ＋${x}`, () => setPlus(plus.filter((v) => v !== x))]);
  for (const x of minus) chips.push([`-${x}`, `ラベル −${x}`, () => setMinus(minus.filter((v) => v !== x))]);

  const apply = async () => {
    setWhy("");
    if (!(await sureDone(ids, send))) return;
    let done = 0;
    const refused: { id: string; no: string; why: string }[] = [];
    try {
      for (let i = 0; i < ids.length; i += STEP) {
        setBusy(ids.length > STEP ? `${i + 1} 〜 ${Math.min(ids.length, i + STEP)} 件目を変更中` : "変更中");
        const v = await saveMany(ids.slice(i, i + STEP), send, { ...(plus.length ? { addLabels: plus } : {}), ...(minus.length ? { removeLabels: minus } : {}) });
        done += v.rows;
        refused.push(...v.refused);
      }
      if (st.opened.peek() && ids.includes(st.opened.peek())) void st.reloadTicket();
      if (done) say(`${done} 件を変更${refused.length ? `（${refused.length} 件は変更不可）` : ""}`);
      setSet({});
      setPlus([]);
      setMinus([]);
      if (refused.length) {
        st.picked.value = new Set(refused.map((x) => x.id));
        setWhy(`${refused.length} 件は変更不可（印を残す）: ${refusedWords(refused)}`);
      } else onDone();
    } catch (e) {
      setWhy(`${done ? `${done} 件を変更したあと、` : ""}まとめて編集に失敗: ${messageOf(e)}`);
    } finally {
      setBusy("");
    }
  };

  const field = (label: string) => <Button type="button" variant="outline" size="sm" className="font-normal" disabled={Boolean(busy)}>{label}<ChevronDownIcon className="size-3.5 opacity-50" /></Button>;
  const hidden = (k: string) => projects.every((p) => isHidden(p, k));
  return (
    <div role="toolbar" aria-label="まとめて編集" className="flex flex-col gap-1.5 border-b bg-accent/50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm font-semibold tabular-nums">{ids.length} 件を選択中</span>
        <Button type="button" variant="ghost" size="icon-xs" className="mr-1" aria-label="選択を解除" title="選択を解除" disabled={Boolean(busy)} onClick={onDone}><XIcon /></Button>
        {one ? <OptionPick project={one} type="STATE" label="状態" value={set.state ?? ""} onChange={(state) => put({ state })}>{field("状態")}</OptionPick> : null}
        <PersonPick project={one} label="担当" value={set.assignee ?? "\u0000"} onChange={(assignee) => put({ assignee })}>{field("担当")}</PersonPick>
        <Picker label="優先度" choices={priorityChoices} value={set.priority ? [set.priority] : []} onChange={([v]) => put({ priority: v as Priority })}>{field("優先度")}</Picker>
        {leveled.value ? <LevelPick value={set.level ?? ""} project={st.projectOf(one)} onChange={(level) => put({ level })}>{field("機密区分")}</LevelPick> : null}
        {hidden("due") ? null : <Due value={set.due} onPick={(due) => put({ due })}>{field("期限")}</Due>}
        {one ? (
          <>
            <OptionPick project={one} type="KIND" label="種類" value={set.kind ?? ""} onChange={(kind) => put({ kind })}>{field("種類")}</OptionPick>
            {hidden("part") ? null : <OptionPick project={one} type="PART" none="なし" label="部品" value={set.part ?? "\u0000"} onChange={(part) => put({ part })}>{field("部品")}</OptionPick>}
            {hidden("sprint") ? null : <PlanPick project={one} type="SPRINT" label="スプリント" value={set.sprint ?? "\u0000"} onChange={(sprint) => put({ sprint })}>{field("スプリント")}</PlanPick>}
            {hidden("release") ? null : <PlanPick project={one} type="RELEASE" label="リリース" value={set.release ?? "\u0000"} onChange={(release) => put({ release })}>{field("リリース")}</PlanPick>}
          </>
        ) : <span className="text-xs text-muted-foreground" title="状態・種類・部品・スプリント・リリースは、プロジェクトごと">状態などは、同じプロジェクトだけを選ぶと変更可能</span>}
        {hidden("labels") ? null : (
          <Labels have={[...new Set(rows.flatMap((r) => r.labels))]} known={[...new Set(st.rows.value.filter((r) => projects.includes(r.project)).flatMap((r) => r.labels))]}
            onAdd={(x) => { setWhy(""); setMinus(minus.filter((v) => v !== x)); if (!plus.includes(x)) setPlus([...plus, x]); }} onRemove={(x) => { setWhy(""); setPlus(plus.filter((v) => v !== x)); if (!minus.includes(x)) setMinus([...minus, x]); }}>{field("ラベル")}</Labels>
        )}
      </div>
      {chips.length || busy ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">変更</span>
          {chips.map(([k, word, off]) => <Chip key={k} tone="plain" label={word} onRemove={busy ? undefined : off}>{word}</Chip>)}
          <Button type="button" size="sm" disabled={Boolean(busy) || !chips.length} onClick={() => void apply()}>{busy ? <Spinner /> : null}{busy || `${ids.length} 件に適用`}</Button>
        </div>
      ) : null}
      <PastDue due={send.due} />
      {why ? <Problem>{why}</Problem> : null}
    </div>
  );
}

function Due({ value, onPick, children }: { value: number | null | undefined; onPick: (v: number | null) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pick = (v: number | null) => { onPick(v); setOpen(false); };
  const today = st.now.value;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="flex w-auto flex-col gap-2 p-2">
        <DayInput end label="期限" value={value ?? null} onChange={pick} />
        <div className="flex gap-1">
          <Button type="button" size="xs" variant="outline" onClick={() => pick(dayEnd(today))}>今日</Button>
          <Button type="button" size="xs" variant="outline" onClick={() => pick(dayEnd(today + 7 * 86_400_000))}>1 週間後</Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => pick(null)}>期限なし</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Labels({ have, known, onAdd, onRemove, children }: { have: string[]; known: string[]; onAdd: (x: string) => void; onRemove: (x: string) => void; children: ReactNode }) {
  const [word, setWord] = useState("");
  const near = known.filter((x) => foldText(x).includes(foldText(word))).sort((a, b) => a.localeCompare(b, "ja")).slice(0, 12);
  const add = () => { if (word.trim()) { onAdd(word.trim()); setWord(""); } };
  return (
    <Popover onOpenChange={() => setWord("")}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="flex w-72 flex-col gap-2 p-2 text-xs">
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); add(); }}>
          <Input autoFocus className="h-7 text-xs" value={word} placeholder="足すラベル" aria-label="足すラベル" onChange={(e) => setWord(e.target.value)} />
          <Button type="submit" size="sm" disabled={!word.trim()}>足す</Button>
        </form>
        {near.length ? <div className="flex flex-wrap gap-1">{near.map((x) => <Button key={x} type="button" size="xs" variant="outline" title={`「${x}」を足す`} onClick={() => onAdd(x)}>＋{x}</Button>)}</div> : null}
        {have.length ? (
          <div className="flex flex-col gap-1 border-t pt-2">
            <span className="text-muted-foreground">外す（選んだチケットに付いているもの）</span>
            <div className="flex flex-wrap gap-1">{have.sort((a, b) => a.localeCompare(b, "ja")).map((x) => <Button key={x} type="button" size="xs" variant="ghost" title={`「${x}」を外す`} onClick={() => onRemove(x)}>−{x}</Button>)}</div>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
