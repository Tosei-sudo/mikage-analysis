// 設定「自動化」（RULE）: きっかけ・条件・動作。動かすのは MIKAGE（チケットの操作は保存のとき、時間と MIKAGE のデータの動きは定期処理の外部ツール）。
import { useState, type ReactNode } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { FieldRow, Note, Notice } from "@/components/app";
import type { Project, Setting } from "../api";
import { oneSetting } from "../more/base";
import { ActDialog, ChipList } from "../more/parts";
import { personChoices, teamChoices } from "../parts";
import * as st from "../state";
import { ClockNotice, checked } from "./Clock";
import { deleteSetting, saveSetting, useSettingId } from "./draft";
import { type Asked, DeleteDialog, ListTab, copyName } from "./ListTab";
import { EVENTS, type If, OPS, type Op, type Pick, RULE_FIELDS, type Rule, type Then, byClock, eventOf, newRule, onOf, readFields, readRule, ruleProblem, ruleWords } from "./model";
import { ValuePick, valueChoices, valueWords } from "./SetEditor";

export function RulesTab({ project }: { project: Project }) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const close = () => setAsked(null);
  return (
    <>
      <ClockNotice project={project.id} type="RULE" />
      <ListTab project={project} type="RULE" add="自動化" empty="自動化なし。例:「承認されたら、状態を次へ」「サブチケットがすべて完了したら、親を確認待ちに」「つながりの画像が判読済みになったら、完了に」" ask={setAsked}
        about="上から順に実行。1 回の保存で実行するのは 1 回のみで、自動化による変更から他の自動化は開始しない。進める順番・必須の項目・承認に反する状態の変更は中止し、理由を履歴に記録"
        words={(s) => ruleWords(readRule(s.body), valueWords)} detail={(s) => (byClock(readRule(s.body)) ? checked(s) : null)} />
      {asked?.kind === "delete" ? <DeleteDialog row={asked.row} about="これまでの実行結果は残る" onClose={close} act={() => deleteSetting(asked.row)} />
        : asked ? <RuleDialog project={project} row={asked.kind === "edit" ? asked.row : undefined} from={asked.kind === "new" ? asked.from : undefined} onClose={close} /> : null}
    </>
  );
}

/** 条件・動作に使える項目（独自の項目も。値は文字で入れる）。 */
interface RuleField { field: string; label: string; pick: Pick; if?: boolean; set?: boolean; ops: Op[] }
const fieldsIn = (project: string): RuleField[] => [
  ...RULE_FIELDS, ...readFields(oneSetting(project, "FIELD")?.body).fields.filter((f) => ["text", "number", "choice"].includes(f.type)).map((f): RuleField => ({ field: `custom:${f.id}`, label: f.name, pick: "text", if: true, set: true, ops: ["is", "not", "empty", "filled"] })),
];

function RuleDialog({ project, row, from, onClose }: { project: Project; row?: Setting; from?: Setting; onClose: () => void }) {
  const [name, setName] = useState(row?.name ?? copyName(from?.name ?? ""));
  const [r, setRule] = useState<Rule>(() => (row ?? from ? readRule((row ?? from)!.body) : newRule()));
  const id = useSettingId();
  const fields = fieldsIn(project.id);
  const problem = ruleProblem(r);
  const words = (field: string, v: unknown) => (field.startsWith("custom:") ? String(v ?? "") : valueWords(field, v));
  const label = (f: string) => fields.find((x) => x.field === f)?.label ?? f;
  const put = (part: Partial<Rule>) => setRule({ ...r, ...part });
  const cond = (i: number, c: If) => put({ if: r.if.map((x, j) => (j === i ? c : x)) });
  const act = (i: number, t: Then) => put({ then: r.then.map((x, j) => (j === i ? t : x)) });
  return (
    <ActDialog wide title={row ? "自動化の編集" : "新しい自動化"} action={row ? "保存" : "作成"} ready={!problem && Boolean(name.trim())} onClose={onClose}
      act={() => saveSetting(project.id, "RULE", row, { name: name.trim(), body: r }, { id })}>
      <div className="flex flex-col gap-3">
        <FieldRow as="label" label="名前"><Input autoFocus value={name} maxLength={100} placeholder="緊急は佐藤へ" onChange={(e) => setName(e.target.value)} /></FieldRow>
        <FieldRow label="きっかけ">
          <NativeSelect size="sm" aria-label="きっかけ" value={eventOf(r)} onChange={(e) => { const o = onOf(e.target.value); setRule({ ...o, if: r.if, then: r.then, ...(o.on === "STALE" ? { days: r.days ?? 7 } : {}), ...(o.on === "STATE" && r.state ? { state: r.state } : {}) }); }}>
            {EVENTS.map((g) => <NativeSelectOptGroup key={g.title} label={g.title}>{g.list.map(([k, w]) => <NativeSelectOption key={k} value={k}>{w}</NativeSelectOption>)}</NativeSelectOptGroup>)}
          </NativeSelect>
          {r.on === "STATE" ? <ValuePick project={project.id} pick="state" label="変更後の状態" none="すべての状態" value={r.state ?? ""} onChange={(state) => setRule({ on: r.on, if: r.if, then: r.then, ...(state ? { state } : {}) })} /> : null}
          {r.on === "STALE" ? <><Input type="number" min={1} max={365} className="h-8 w-20 text-right" aria-label="動きのない日数" value={r.days ?? ""} onChange={(e) => put({ days: Math.round(Number(e.target.value)) || undefined })} /><span className="text-xs text-muted-foreground">日</span></> : null}
          {r.on === "DATA" ? <Note className="basis-full">{r.data === "TRAINED" ? "「AI 学習（物体検出）」の詳細パラメータで、このチケットの番号を指定した学習が対象" : "チケットの「つながり」に追加したデータが対象。追加後の変化を定期処理が確認したときに実行"}</Note>
            : byClock(r) ? <Note className="basis-full">定期処理が確認したときに実行</Note> : null}
        </FieldRow>
        <Rows label="条件" note={r.if.length > 1 ? "すべてに該当するとき" : undefined} add="条件" onAdd={() => put({ if: [...r.if, { field: "priority", op: "is", value: "" }] })}>
          {r.if.map((c, i) => {
            const f = fields.find((x) => x.field === c.field);
            return (
              <Line key={i} label={`条件 ${i + 1}`} onRemove={() => put({ if: r.if.filter((_, j) => j !== i) })}>
                <NativeSelect size="sm" aria-label={`条件 ${i + 1} の項目`} value={c.field} onChange={(e) => { const next = fields.find((x) => x.field === e.target.value)!; cond(i, { field: next.field, op: next.ops[0], ...(needs(next.ops[0]) ? { value: "" } : {}) }); }}>
                  {fields.filter((x) => x.if).map((x) => <NativeSelectOption key={x.field} value={x.field}>{x.label}</NativeSelectOption>)}
                </NativeSelect>
                <NativeSelect size="sm" aria-label={`条件 ${i + 1} の比較方法`} value={c.op} onChange={(e) => { const op = e.target.value as Op; const one = Array.isArray(c.value) ? c.value[0] ?? "" : c.value ?? ""; cond(i, { field: c.field, op, ...(needs(op) ? { value: op === "in" ? (one ? [one] : []) : one } : {}) }); }}>
                  {(f?.ops ?? [c.op]).map((o) => <NativeSelectOption key={o} value={o}>{OPS[o]}</NativeSelectOption>)}
                </NativeSelect>
                {!needs(c.op) || !f ? null : c.op === "in" ? <Many project={project.id} pick={f.pick} value={Array.isArray(c.value) ? c.value.map(String) : []} onChange={(value) => cond(i, { ...c, value })} />
                  : <ValuePick project={project.id} pick={f.pick} label={`条件 ${i + 1} の値`} value={String(c.value ?? "")} onChange={(value) => cond(i, { ...c, value })} />}
              </Line>
            );
          })}
        </Rows>
        <Rows label="動作" add="動作" onAdd={() => put({ then: [...r.then, { do: "set", field: "assignee", value: "" }] })}>
          {r.then.map((t, i) => (
            <Line key={i} label={`動作 ${i + 1}`} onRemove={() => put({ then: r.then.filter((_, j) => j !== i) })}>
              <NativeSelect size="sm" aria-label={`動作 ${i + 1}`} value={t.do === "set" ? `set:${t.field}` : t.do} onChange={(e) => {
                const v = e.target.value;
                act(i, v.startsWith("set:") ? { do: "set", field: v.slice(4), value: "" } : v === "label" ? { do: "label", value: "" } : v === "comment" ? { do: "comment", text: "" } : v === "notify" ? { do: "notify", users: [], teams: [], developers: false } : { do: "watch", users: [] });
              }}>
                {fields.filter((x) => x.set).map((x) => <NativeSelectOption key={x.field} value={`set:${x.field}`}>{x.label}を変更</NativeSelectOption>)}
                <NativeSelectOption value="label">ラベルを追加</NativeSelectOption><NativeSelectOption value="comment">コメントを追加</NativeSelectOption><NativeSelectOption value="watch">ウォッチに追加</NativeSelectOption>
                {st.home.value?.notices || t.do === "notify" ? <NativeSelectOption value="notify">通知</NativeSelectOption> : null}
              </NativeSelect>
              {t.do === "set" ? <ValuePick project={project.id} pick={fields.find((x) => x.field === t.field)?.pick ?? "text"} label={`${label(t.field)}の値`} none={["kind", "priority", "state"].includes(t.field) ? "選択" : "空にする"} value={String(t.value ?? "")} onChange={(value) => act(i, { ...t, value })} />
                : t.do === "label" ? <Input className="h-8 w-44" maxLength={64} aria-label="追加するラベル" value={t.value} onChange={(e) => act(i, { ...t, value: e.target.value })} />
                  : t.do === "comment" ? <Textarea className="min-h-14 text-sm" maxLength={2000} aria-label="追加するコメント" placeholder="@ユーザー名 で通知" value={t.text} onChange={(e) => act(i, { ...t, text: e.target.value })} />
                    : <ChipList label="人" values={t.users} choices={personChoices(st.people.value, project.id)} onChange={(users) => act(i, { ...t, users })} />}
              {t.do === "notify" ? <Told value={t} onChange={(v) => act(i, v)} /> : null}
            </Line>
          ))}
        </Rows>
        <Notice tone={problem ? "warn" : "info"} quiet>{problem || ruleWords(r, words).replace(/custom:F\d+/g, label)}</Notice>
        {r.if.length ? null : <Notice tone="warn" quiet>条件なし: きっかけに該当するすべてのチケットに適用</Notice>}
      </div>
    </ActDialog>
  );
}
/** 「知らせる」の宛先のうち、人のほか（チーム・開発者グループ）。通知に出るのは自動化の名前。 */
function Told({ value, onChange }: { value: Extract<Then, { do: "notify" }>; onChange: (v: Then) => void }) {
  return (
    <>
      <ChipList label="チーム" values={value.teams} choices={teamChoices(st.home.value?.teams ?? [])} onChange={(teams) => onChange({ ...value, teams })} />
      {st.home.value?.noticeGroup || value.developers ? <label className="flex items-center gap-1.5 text-sm"><Checkbox checked={value.developers} onCheckedChange={(on) => onChange({ ...value, developers: on === true })} />開発者グループ</label> : null}
      <Note className="basis-full">通知に自動化の名前を表示。チケットを閲覧できない人と、操作した本人には通知しない</Note>
    </>
  );
}
const needs = (op: Op): boolean => op !== "empty" && op !== "filled";

function Rows({ label, note, add, onAdd, children }: { label: string; note?: string; add: string; onAdd: () => void; children: ReactNode }) {
  return (
    <FieldRow label={label} className="items-start" note={note}>
      <div className="flex w-full flex-col gap-1.5">{children}<Button type="button" variant="outline" size="xs" className="self-start" onClick={onAdd}><PlusIcon />{add}</Button></div>
    </FieldRow>
  );
}
function Line({ label, onRemove, children }: { label: string; onRemove: () => void; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex items-start gap-1.5 rounded-md bg-muted/60 p-1.5">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={`${label}を削除`} title="削除" onClick={onRemove}><XIcon /></Button>
    </div>
  );
}
function Many({ project, pick, value, onChange }: { project: string; pick: Pick; value: string[]; onChange: (v: string[]) => void }) {
  return <ChipList label="値" values={value} choices={valueChoices(project, pick)} onChange={onChange} />;
}
