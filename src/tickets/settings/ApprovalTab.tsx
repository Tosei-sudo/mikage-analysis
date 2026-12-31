// 設定「承認」（APPROVAL）: この状態に入る前に承認が要る、の決まり。申請・承認・差し戻しはチケットの詳細で。
import { Input } from "@/components/ui/input";
import { Check, FieldRow, Notice } from "@/components/app";
import type { Project } from "../api";
import { optionsOf } from "../more/base";
import { ChipList } from "../more/parts";
import { optionChoice, personChoices, teamChoices } from "../parts";
import * as st from "../state";
import { SettingForm, useSetting } from "./draft";
import { approvalProblem, readApproval } from "./model";

export function ApprovalTab({ project }: { project: Project }) {
  const draft = useSetting(project, "APPROVAL", readApproval);
  const v = draft.value;
  const set = (part: Partial<typeof v>) => draft.set({ ...v, ...part });
  const name = (ids: string[]) => ids.map((id) => `「${st.optionOf(id)?.name ?? "（不明）"}」`).join("・");
  const problem = approvalProblem(v);
  return (
    <SettingForm project={project} draft={draft} problem={problem} about="チケットを選択した状態に進める前に、承認を必須とする設定。申請・承認・差し戻しはチケットの詳細から">
      <div className="flex flex-col gap-2">
        <FieldRow label="承認が必要な状態" labelWidth="8rem" note={v.states.length ? undefined : "選択すると承認が必要。空の場合は承認なし"}>
          <ChipList label="状態" values={v.states} choices={optionsOf(project.id, "STATE").map(optionChoice)} onChange={(states) => set({ states })} />
        </FieldRow>
        <FieldRow label="対象の種類" labelWidth="8rem">
          <ChipList label="種類" none="すべての種類" values={v.kinds} choices={optionsOf(project.id, "KIND").map(optionChoice)} onChange={(kinds) => set({ kinds })} />
        </FieldRow>
        <FieldRow label="承認者" labelWidth="8rem">
          <ChipList label="人" none={v.teams.length ? undefined : "管理者"} values={v.users} choices={personChoices(st.people.value, project.id)} onChange={(users) => set({ users })} />
        </FieldRow>
        <FieldRow label="承認するチーム" labelWidth="8rem" note={v.teams.length ? "下のチームの人も承認可能" : undefined}>
          <ChipList label="チーム" values={v.teams} choices={teamChoices(st.home.value?.teams ?? [])} onChange={(teams) => set({ teams })} />
        </FieldRow>
        <FieldRow label="必要な人数" labelWidth="8rem">
          <Input type="number" min={1} max={20} className="h-8 w-20 text-right" aria-label="必要な人数" value={v.count} onChange={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1) set({ count: Math.min(20, n) }); }} />
          <span className="text-xs text-muted-foreground">人</span>
        </FieldRow>
        <FieldRow label="申請した本人" labelWidth="8rem"><Check checked={v.self} onChange={(self) => set({ self })}>本人の承認も人数に含める</Check></FieldRow>
      </div>
      {v.states.length && !problem ? <Notice>{v.kinds.length ? `${name(v.kinds)}のチケットは、` : "すべてのチケットは、"}{name(v.states)}に入る前に {v.count} 人の承認が必要</Notice> : null}
    </SettingForm>
  );
}
