// 設定「進める順番」（FLOW）: 今の状態（行）から、進める状態（列）。行のすべてに印があれば制限なし。
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Project } from "../api";
import { optionsOf } from "../more/base";
import { StateBadge } from "../parts";
import { SettingForm, useSetting } from "./draft";
import { canMove, deadEnds, readFlow, setMove } from "./model";

export function FlowTab({ project }: { project: Project }) {
  const draft = useSetting(project, "FLOW", readFlow);
  const states = optionsOf(project.id, "STATE");
  const ids = states.map((s) => s.id);
  const v = draft.value;
  const stuck = deadEnds(v, states);
  const free = !Object.keys(v.moves).length;
  /** 並びの順に、前後 1 つずつだけ（よくある決め方の下書き）。 */
  const inLine = () => draft.set({ moves: Object.fromEntries(ids.map((id, i) => [id, [ids[i - 1], ids[i + 1]].filter(Boolean)])) });
  return (
    <SettingForm project={project} draft={draft} about="左の状態から進める状態にチェックを入れる。チェックのない状態へは、かんばんでも詳細でも変更不可">
      <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={free} onClick={() => draft.set({ moves: {} })}>制限を解除</Button>
        <Button type="button" size="sm" variant="outline" onClick={inLine}>前後の状態のみに制限</Button>
        <span className="text-xs text-muted-foreground">{free ? "現在は制限なし（すべての状態の間で変更可能）" : ""}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="border-collapse text-sm">
          <thead>
            <tr className="bg-muted">
              <th className="border px-3 py-2 text-left text-xs font-semibold text-muted-foreground">現在の状態 ＼ 進める状態</th>
              {states.map((s) => <th key={s.id} className="border px-2 py-2 text-center"><StateBadge id={s.id} /></th>)}
              <th className="border px-2 py-2" />
            </tr>
          </thead>
          <tbody>
            {states.map((from) => (
              <tr key={from.id}>
                <th className="border px-3 py-1.5 text-left font-normal"><StateBadge id={from.id} /></th>
                {states.map((to) => (
                  <td key={to.id} className={cn("border px-2 py-1.5 text-center", from.id === to.id && "bg-muted")}>
                    {from.id === to.id ? null : <Checkbox aria-label={`${from.name}から${to.name}へ`} checked={canMove(v, from.id, to.id)} onCheckedChange={(on) => draft.set(setMove(v, from.id, to.id, on === true, ids))} />}
                  </td>
                ))}
                <td className="border px-1 py-1 text-center">
                  <Button type="button" variant="ghost" size="xs" disabled={!(from.id in v.moves)} onClick={() => { const { [from.id]: _gone, ...moves } = v.moves; draft.set({ moves }); }}>すべて</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {stuck.length ? <Notice tone="warn">進める状態のない未完了の状態: {stuck.map((id) => states.find((s) => s.id === id)?.name).join("・")}</Notice> : null}
    </SettingForm>
  );
}
