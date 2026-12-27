// 一覧の左の欄: プロジェクト・自分・このプロジェクト・保存した検索。押すと、その条件の一覧になる。
import { useMemo, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Row } from "../api";
import * as m from "../model";
import { SavedSearches } from "../search/Saved";
import * as st from "../state";

interface View { label: string; project: string; filter: m.Filter; bad?: boolean }

const MINE: Omit<View, "project">[] = [
  { label: "担当", filter: { state: ["@open"], assignee: ["@me"] } },
  { label: "期限超過", filter: { state: ["@open"], assignee: ["@me"], due: ["@over"] }, bad: true },
  { label: "報告したもの", filter: { state: ["@open"], reporter: ["@me"] } },
  { label: "ウォッチ中", filter: { state: ["@open"], flag: ["@watching"] } },
];
const HERE: Omit<View, "project">[] = [
  { label: "未割り当て", filter: { state: ["@open"], assignee: ["@none"] } },
  { label: "期限超過", filter: { state: ["@open"], due: ["@over"] }, bad: true },
  { label: "今週完了", filter: { state: ["@DONE"], closed: ["@week"] } },
];

/** 左の欄の 1 行（保存した検索も同じ形）。 */
export function SideRow({ label, count, on, bad, onClick, title, children }: { label: string; count?: number; on?: boolean; bad?: boolean; onClick: () => void; title?: string; children?: ReactNode }) {
  return (
    <div className={cn("group flex items-center rounded-md", on ? "bg-accent font-semibold text-primary" : "hover:bg-muted")}>
      <button type="button" aria-current={on ? "true" : undefined} title={title ?? label} onClick={onClick} className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1 text-left text-sm">
        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
        {count === undefined ? null : <span className={cn("text-xs tabular-nums", bad && count ? "font-semibold text-destructive" : !on && "text-muted-foreground")}>{count}</span>}
      </button>
      {children}
    </div>
  );
}
export const SideHead = ({ children }: { children: ReactNode }) => <h3 className="px-2.5 pt-3 pb-1 text-xs font-semibold text-muted-foreground first:pt-0">{children}</h3>;

export function Sidebar() {
  const rows = st.live.value;
  const eye = st.eye.value;
  const project = st.project.value;
  const filter = st.filter.value;
  const list = st.projects.value;
  const now = st.screen.value;
  const count = useMemo(() => {
    const open = new Map<string, number>();
    let all = 0;
    for (const r of rows) if (r.stateClass !== "DONE") { all++; open.set(r.project, (open.get(r.project) ?? 0) + 1); }
    const n = (from: Row[], f: m.Filter) => from.reduce((k, r) => k + Number(m.passes(r, f, eye)), 0);
    const here = project ? rows.filter((r) => r.project === project) : rows;
    return { all, open, mine: MINE.map((v) => n(rows, v.filter)), here: HERE.map((v) => n(here, v.filter)) };
  }, [rows, eye, project]);
  const on = (v: View) => now !== "notices" && project === v.project && m.sameFilter(filter, v.filter) && !st.query.value;
  const go = (v: View) => {
    st.setQuery("");
    st.filter.value = v.filter;
    void st.show("list", v.project);
  };
  const row = (v: View, n: number) => <SideRow key={v.label} label={v.label} count={n} bad={v.bad} on={on(v)} onClick={() => go(v)} />;
  return (
    <nav aria-label="チケットの絞り込み" className="ticketSide w-52 shrink-0 overflow-auto border-r bg-page px-2 py-3">
      <SideHead>プロジェクト</SideHead>
      {row({ label: "すべて", project: "", filter: m.OPEN_ONLY }, count.all)}
      {list.map((p) => <SideRow key={p.id} label={p.name} title={p.description || p.name} count={count.open.get(p.id) ?? 0} on={on({ label: p.name, project: p.id, filter: m.OPEN_ONLY })} onClick={() => go({ label: p.name, project: p.id, filter: m.OPEN_ONLY })} />)}
      <SideHead>自分</SideHead>
      {MINE.map((v, i) => row({ ...v, project: "" }, count.mine[i]))}
      <SideRow label="通知" count={st.noticesUnread.value} bad on={now === "notices"} onClick={() => void st.show("notices")} />
      <SideHead>{project ? "このプロジェクト" : "すべてのプロジェクト"}</SideHead>
      {HERE.map((v, i) => row({ ...v, project }, count.here[i]))}
      <SavedSearches />
    </nav>
  );
}
