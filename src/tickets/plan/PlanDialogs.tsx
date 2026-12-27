// 計画の窓: 作成・編集、スプリントの終了（終わらなかったチケットの移し先）、リリースノート、削除。
import { useEffect, useMemo, useState } from "react";
import { CopyIcon, DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { FieldRow, Note, Problem } from "@/components/app";
import { copyText, safeName, saveText } from "@/export/save";
import { ask, newId, type Plan, type Row } from "../api";
import { fail, messageOf, plansNow, say, ticketSource } from "../more/base";
import { dayOf } from "../more/days";
import { ActDialog } from "../more/parts";
import { DayInput } from "../parts";
import { call, now, putRows, refresh, reloadHome, rows } from "../state";
import { PLAN_WORD, type PlanType, nextPlan, planField, plansOf, rowsIn } from "./plans";

export function PlanDialog({ project, type, plan, onClose }: { project: string; type: PlanType; plan?: Plan; onClose: () => void }) {
  const first = useMemo(() => plan ?? { ...nextPlan(plansNow().filter((p) => p.project === project), type, now.peek()), goal: "", notes: "" }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const id = useMemo(() => newId("plan"), []);
  const [name, setName] = useState(first.name);
  const [goal, setGoal] = useState(first.goal);
  const [start, setStart] = useState(first.start);
  const [end, setEnd] = useState(first.end);
  const wrong = start !== null && end !== null && dayOf(end) < dayOf(start);
  const late = wrong ? <span className="text-destructive">始まりの日が{type === "SPRINT" ? "終わりの日" : "公開の日"}より後</span> : undefined;
  const word = PLAN_WORD[type];
  return (
    <ActDialog title={plan ? `${word}の編集` : `新しい${word}`} action={plan ? "保存" : "作成"} ready={Boolean(name.trim()) && !wrong} onClose={onClose}
      act={async () => {
        await call("plan_save", { ...(plan ? { id: plan.id } : { newId: id }), project, set: { ...(plan ? {} : { type, status: "PLANNED" }), name: name.trim(), goal: goal.trim(), start, end } });
        await reloadHome();
      }}>
      <div className="flex flex-col gap-1.5">
        <FieldRow as="label" label="名前"><Input autoFocus value={name} maxLength={100} placeholder={type === "SPRINT" ? "スプリント 1" : "1 月リリース"} onChange={(e) => setName(e.target.value)} /></FieldRow>
        {type === "SPRINT" ? (
          <FieldRow label="期間" note={late}><DayInput label="始まりの日" value={start} onChange={setStart} /><span className="text-xs text-muted-foreground">〜</span><DayInput label="終わりの日" value={end} end onChange={setEnd} /></FieldRow>
        ) : (
          <>
            <FieldRow label="公開の日" note={late}><DayInput label="公開の日" value={end} end onChange={setEnd} /></FieldRow>
            <FieldRow label="始まりの日"><DayInput label="始まりの日" value={start} onChange={setStart} /><Note>残りの推移を数え始める日</Note></FieldRow>
          </>
        )}
        <FieldRow as="label" label="ねらい"><Textarea className="min-h-16 text-sm" value={goal} maxLength={1000} placeholder={type === "SPRINT" ? "この期間で終わらせること" : "このリリースで届けること"} onChange={(e) => setGoal(e.target.value)} /></FieldRow>
      </div>
    </ActDialog>
  );
}

/** 終了: 終わらなかったチケットを、次の計画か「計画なし」へ。 */
export function FinishDialog({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const own = rowsIn(rows.value, plan.project, plan.type, plan.id);
  const open = own.filter((r) => r.stateClass !== "DONE");
  const next = plansOf(plansNow(), plan.project, plan.type, false).filter((p) => p.id !== plan.id);
  const [to, setTo] = useState(next[0]?.id ?? "");
  const word = PLAN_WORD[plan.type];
  return (
    <ActDialog title={`${plan.name}を${plan.type === "SPRINT" ? "終了" : "公開済みに"}`} action={plan.type === "SPRINT" ? "終了" : "公開済みにする"} onClose={onClose}
      about={`完了 ${own.length - open.length} 件・終わらなかったチケット ${open.length} 件`}
      act={async () => {
        await call<{ plan: Plan; moved: number }>("plan_finish", { id: plan.id, ...(open.length && to ? { to } : {}) });
        putMoved(open, plan, to);
        await Promise.all([reloadHome(), refresh()]);
        say(open.length ? `${plan.name}を終了。${open.length} 件を${to ? `「${next.find((p) => p.id === to)?.name}」` : "「計画なし」"}へ移動` : `${plan.name}を終了`);
      }}>
      {open.length ? (
        <FieldRow as="label" label="移す先" labelWidth="4.5rem">
          <NativeSelect value={to} onChange={(e) => setTo(e.target.value)}>
            {next.map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.name}</NativeSelectOption>)}
            <NativeSelectOption value="">計画なし（{word}に入れない）</NativeSelectOption>
          </NativeSelect>
        </FieldRow>
      ) : null}
    </ActDialog>
  );
}
/** 移したチケットを、読み足しを待たずに画面へ。 */
const putMoved = (list: Row[], plan: Plan, to: string): void => putRows(list.map((r) => ({ ...r, [planField(plan.type)]: to })));

export function DeletePlanDialog({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const own = rows.value.filter((r) => r[planField(plan.type)] === plan.id);
  return (
    <ActDialog title={`${plan.name}を削除`} action="削除" danger onClose={onClose} about={own.length ? `入っているチケット ${own.length} 件は削除されず、「計画なし」に戻る` : "入っているチケットなし"}
      act={async () => {
        await call("plan_delete", { id: plan.id });
        putMoved(own, plan, "");
        await Promise.all([reloadHome(), refresh()]);
      }} />
  );
}

/** リリースノートの下書き（完了したチケットを種類ごとに。MIKAGE が作る）。直してからコピー・保存。 */
export function NotesDialog({ plan, onClose }: { plan: Plan; onClose: () => void }) {
  const [name, setName] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [level, setLevel] = useState("");
  const [why, setWhy] = useState("");
  useEffect(() => {
    let on = true;
    call<{ name: string; text: string; level?: string }>(ask("release_notes", { plan: plan.id })).then((v) => { if (on) { setName(v.name); setText(v.text); setLevel(v.level ?? ""); } }, (e) => { if (on) setWhy(messageOf(e)); });
    return () => { on = false; };
  }, [plan.id]);
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>{plan.name}のリリースノート</DialogTitle><DialogDescription>完了したチケットからの下書き。ここで直してからコピーか保存（この欄の変更は残らない）</DialogDescription></DialogHeader>
        {why ? <Problem>{why}</Problem> : text === null ? <Spinner className="m-auto" /> : <Textarea aria-label="リリースノートの下書き" className="h-[50vh] font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} />}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={!text} onClick={() => saveText(`${safeName((name || `リリースノート_${plan.name}`).replace(/\.md$/i, ""))}.md`, text!, "text/markdown", ticketSource(undefined, level))}><DownloadIcon />保存（Markdown）</Button>
          <Button disabled={!text} onClick={() => void copyText(text!, ticketSource(undefined, level)).then(() => say("リリースノートをコピー"), (e) => fail("コピー", e))}><CopyIcon />コピー</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
