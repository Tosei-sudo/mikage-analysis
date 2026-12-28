// 設定「テンプレート」（TEMPLATE）と「繰り返し」（REPEAT）: 新しいチケットに入れておく値と、いっしょに作るサブチケット。繰り返しは決まった日時に、定期処理の外部ツールが作る。
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Check, FieldRow, Note } from "@/components/app";
import type { Project, Setting } from "../api";
import { shortTime } from "../model";
import { weekdayText } from "../more/days";
import { ActDialog } from "../more/parts";
import { DayInput } from "../parts";
import * as st from "../state";
import { ClockNotice } from "./Clock";
import { deleteSetting, saveSetting, useSettingId } from "./draft";
import { type Asked, DeleteDialog, ListTab, copyName } from "./ListTab";
import { DAYS, type Every, type Repeat, type Template, isoDay, newRepeat, nextRuns, readRepeat, readTemplate, repeatProblem, repeatWords } from "./model";
import { Children, SetEditor, keptChildren, valueWords } from "./SetEditor";

/** 入れておく値の短い説明。 */
function setWords(t: Template): string {
  const s = t.set;
  const list = [typeof s.title === "string" ? `「${s.title}」` : "", ...["kind", "priority", "assignee", "part"].map((k) => (s[k] ? valueWords(k, s[k]) : "")), t.children.length ? `サブチケット ${t.children.length} 件` : ""];
  return list.filter(Boolean).join("・") || "値なし";
}

export function TemplatesTab({ project }: { project: Project }) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const close = () => setAsked(null);
  return (
    <>
      <ListTab project={project} type="TEMPLATE" add="テンプレート" empty="テンプレートなし。よく作るチケットの題名・内容・担当・サブチケットを入れておける" ask={setAsked} withSwitch={false}
        about="「新規チケット」の窓で選ぶと、入れておいた値とサブチケットが付く" words={(s) => setWords(readTemplate(s.body))} />
      {asked?.kind === "delete" ? <DeleteDialog row={asked.row} about="作ったチケットは残る" onClose={close} act={() => deleteSetting(asked.row)} />
        : asked ? <TemplateDialog project={project} row={asked.kind === "edit" ? asked.row : undefined} from={asked.kind === "new" ? asked.from : undefined} onClose={close} /> : null}
    </>
  );
}

function TemplateDialog({ project, row, from, onClose }: { project: Project; row?: Setting; from?: Setting; onClose: () => void }) {
  const [name, setName] = useState(row?.name ?? copyName(from?.name ?? ""));
  const [t, setT] = useState<Template>(() => readTemplate((row ?? from)?.body));
  const id = useSettingId();
  return (
    <ActDialog wide title={row ? "テンプレートの編集" : "新しいテンプレート"} action={row ? "保存" : "作成"} ready={Boolean(name.trim())} onClose={onClose}
      act={() => saveSetting(project.id, "TEMPLATE", row, { name: name.trim(), body: { set: t.set, children: keptChildren(t.children) } }, { id })}>
      <div className="flex flex-col gap-1">
        <FieldRow as="label" label="名前" className="mb-1 border-b pb-3"><Input autoFocus value={name} maxLength={100} placeholder="衛星のモードを足す" onChange={(e) => setName(e.target.value)} /></FieldRow>
        <SetEditor project={project.id} value={t.set} titleHint="空なら、作るときに入力" onChange={(set) => setT({ ...t, set })} />
        <Children project={project.id} value={t.children} onChange={(children) => setT({ ...t, children })} />
      </div>
    </ActDialog>
  );
}

const when = (ms: number, now: number): string => `${shortTime(ms, now)}（${weekdayText(ms)}）`;

export function RepeatsTab({ project }: { project: Project }) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const close = () => setAsked(null);
  const now = st.now.value;
  const detail = (s: Setting) => {
    const next = s.active ? nextRuns(readRepeat(s.body, now), now, 1)[0] : undefined;
    return [s.active ? (next === undefined ? "次の予定なし（終わりの日を過ぎた）" : `次: ${when(next, now)}`) : "停止中", s.ranAt ? `最後の確認: ${when(s.ranAt, now)}` : ""].filter(Boolean).join("・");
  };
  return (
    <>
      <ClockNotice project={project.id} type="REPEAT" />
      <ListTab project={project} type="REPEAT" add="繰り返し" empty="繰り返しなし。週次の点検・月末の報告など、決まった日に作るチケットを登録できる" ask={setAsked}
        about="決まった日時に、定期処理がチケットを作る。定期処理が止まっていた分は、次に動いたときに作る"
        words={(s) => `${repeatWords(readRepeat(s.body, now))}　${setWords(readTemplate(s.body))}`} detail={detail} />
      {asked?.kind === "delete" ? <DeleteDialog row={asked.row} about="作ったチケットは残る" onClose={close} act={() => deleteSetting(asked.row)} />
        : asked ? <RepeatDialog project={project} row={asked.kind === "edit" ? asked.row : undefined} from={asked.kind === "new" ? asked.from : undefined} onClose={close} /> : null}
    </>
  );
}

function RepeatDialog({ project, row, from, onClose }: { project: Project; row?: Setting; from?: Setting; onClose: () => void }) {
  const now = st.now.peek();
  const [name, setName] = useState(row?.name ?? copyName(from?.name ?? ""));
  const [r, setR] = useState<Repeat>(() => (row ?? from ? readRepeat((row ?? from)!.body, now) : newRepeat(now)));
  const id = useSettingId();
  const put = (part: Partial<Repeat>) => setR({ ...r, ...part });
  const problem = repeatProblem(r);
  const every = (e: Every) => { const { days: _d, day: _m, ...rest } = r; setR({ ...rest, every: e, ...(e === "WEEK" ? { days: r.days?.length ? r.days : [isoDay(now)] } : e === "MONTH" ? { day: r.day ?? 1 } : {}) }); };
  const next = problem ? [] : nextRuns(r, now, 3);
  return (
    <ActDialog wide title={row ? "繰り返しの編集" : "新しい繰り返し"} action={row ? "保存" : "作成"} ready={!problem} onClose={onClose}
      act={() => saveSetting(project.id, "REPEAT", row, { name: name.trim() || String(r.set.title), body: { ...r, children: keptChildren(r.children) } }, { id })}>
      <div className="flex flex-col gap-1">
        <FieldRow as="label" label="名前"><Input autoFocus value={name} maxLength={100} placeholder="空なら題名と同じ" onChange={(e) => setName(e.target.value)} /></FieldRow>
        <FieldRow label="いつ">
          <Input type="number" min={1} max={52} className="h-8 w-16 text-right" aria-label="間隔" value={r.n} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1) put({ n: Math.min(52, n) }); }} />
          <NativeSelect size="sm" aria-label="間隔の単位" value={r.every} onChange={(e) => every(e.target.value as Every)}>
            <NativeSelectOption value="DAY">日ごと</NativeSelectOption><NativeSelectOption value="WEEK">週ごと</NativeSelectOption><NativeSelectOption value="MONTH">か月ごと</NativeSelectOption>
          </NativeSelect>
          {r.every === "WEEK" ? (
            <ToggleGroup type="multiple" variant="outline" size="sm" aria-label="曜日" value={(r.days ?? []).map(String)} onValueChange={(d) => put({ days: d.map(Number).sort((a, b) => a - b) })}>
              {DAYS.map(([n, w]) => <ToggleGroupItem key={n} value={String(n)} className="px-2.5 text-xs">{w}</ToggleGroupItem>)}
            </ToggleGroup>
          ) : null}
          {r.every === "MONTH" ? (
            <NativeSelect size="sm" aria-label="日" value={r.day ?? 1} onChange={(e) => put({ day: Number(e.target.value) })}>
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <NativeSelectOption key={d} value={d}>{d} 日</NativeSelectOption>)}<NativeSelectOption value={-1}>末日</NativeSelectOption>
            </NativeSelect>
          ) : null}
          <Input type="time" className="h-8 w-28" aria-label="時刻" value={r.at} onChange={(e) => { if (e.target.value) put({ at: e.target.value }); }} />
        </FieldRow>
        <FieldRow label="期間">
          <DayInput label="始まりの日" value={r.from} onChange={(v) => { if (v !== null) put({ from: v }); }} /><span className="text-xs text-muted-foreground">〜</span>
          <DayInput label="終わりの日" value={r.until ?? null} end onChange={(v) => { const { until: _u, ...rest } = r; setR(v === null ? rest : { ...rest, until: v }); }} />
          {r.until === undefined ? <Note>終わりなし</Note> : null}
        </FieldRow>
        <FieldRow label="期限">
          <Check checked={r.dueDays !== undefined} onChange={(on) => { const { dueDays: _d, ...rest } = r; setR(on ? { ...rest, dueDays: 3 } : rest); }}>期限を付ける</Check>
          {r.dueDays !== undefined ? <><Input type="number" min={0} max={365} className="h-8 w-16 text-right" aria-label="期限までの日数" value={r.dueDays} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 0) put({ dueDays: n }); }} /><span className="text-xs text-muted-foreground">日後</span></> : null}
        </FieldRow>
        <Note className="border-b pb-3 pl-24">{problem ? <span className="text-destructive">{problem}</span> : next.length ? `次: ${next.map((ms) => when(ms, now)).join("、")}` : "この期間に作る日なし"}</Note>
        <SetEditor project={project.id} value={r.set} onChange={(set) => put({ set })} />
        <Children project={project.id} value={r.children} onChange={(children) => put({ children })} />
      </div>
    </ActDialog>
  );
}
