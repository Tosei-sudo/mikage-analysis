// 画面「データ管理」（tsudo 2026-12-30「データの一貫性を保つ機能を補強したい。まず一番欲しいのが、分類の統合ツール」。
// 決まりは QGIS_SKYWATCH の docs/features/data-management.md）: 左にすること、右にその画面。分類体系を編集できる管理者だけに出る。
import { useEffect, type ComponentType } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { ChangesPage } from "./ChangesPage";
import { CheckPage } from "./CheckPage";
import { unseen } from "./count";
import { DeletedPage } from "./DeletedPage";
import { ActivityPage, ClassPage, IndividualPage } from "./MergePage";
import { NewsPage } from "./NewsPage";
import { UndoDialog } from "./parts";
import { RelabelPage } from "./RelabelPage";
import * as m from "./model";
import * as st from "./state";

/** 左の並び。することを足すときは、ここに 1 行と state.ts の Page。count: 名前の横の数（bad: 直さないと先に進めないもの）。 */
const GROUPS: { name: string; items: { page: st.Page; label: string; Body: ComponentType; count?: () => number; countTitle?: string; bad?: boolean }[] }[] = [
  { name: "そろえる", items: [
    { page: "merge", label: "分類の統合", Body: ClassPage },
    { page: "activities", label: "活動の統合", Body: ActivityPage },
    { page: "individuals", label: "個体の統合", Body: IndividualPage },
    { page: "relabel", label: "記録の付け直し", Body: RelabelPage },
  ] },
  { name: "点検", items: [
    { page: "news", label: "新しく増えた項目", Body: NewsPage, count: () => unseen.value, countTitle: "未確認の項目" },
    { page: "check", label: "データの点検", Body: CheckPage },
  ] },
  { name: "記録", items: [
    { page: "changes", label: "変更の記録", Body: ChangesPage, count: () => (st.half.value && !st.half.value.running ? 1 : 0), countTitle: "途中の変更", bad: true },
    { page: "deleted", label: "削除データの復元", Body: DeletedPage },
  ] },
];

function Side() {
  const now = st.page.value;
  return (
    <nav aria-label="データ管理の画面" className="flex w-44 shrink-0 flex-col overflow-y-auto border-r bg-page px-2 py-3">
      {GROUPS.map((g) => (
        <section key={g.name} aria-label={g.name} className="mb-3">
          <h2 className="px-2 pb-1 text-xs font-semibold text-muted-foreground">{g.name}</h2>
          {g.items.map((i) => {
            const n = i.count?.() ?? 0;
            return (
              <button key={i.page} type="button" aria-current={now === i.page ? "page" : undefined} onClick={() => st.show(i.page)}
                className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent", now === i.page && "bg-accent font-semibold text-primary")}>
                {i.label}
                {n ? <span title={i.countTitle} className={cn("rounded-full px-1.5 text-[11px] leading-4 font-bold tabular-nums", i.bad ? "bg-destructive text-white" : "bg-primary text-primary-foreground")}>{m.count(n)}</span> : null}
              </button>
            );
          })}
        </section>
      ))}
      <span className="flex-1" />
      <Button variant="ghost" size="sm" className="justify-start text-muted-foreground" disabled={st.reading.value} onClick={() => void st.read().then(st.countAll)}><RefreshCwIcon className={cn(st.reading.value && "animate-spin")} />更新</Button>
    </nav>
  );
}

export function ManageView() {
  useEffect(() => {
    st.watch();
    void st.read().then(st.readHash);
    window.addEventListener("hashchange", st.readHash);
    return () => window.removeEventListener("hashchange", st.readHash);
  }, []);
  const problem = st.problem.value;
  if (!st.home.value) {
    return problem ? (
      <div className="m-auto flex max-w-lg flex-col items-center gap-3 p-4">
        <Notice tone="bad">{problem}</Notice>
        <Button variant="outline" onClick={() => void st.read().then(st.readHash)}>もう一度</Button>
      </div>
    ) : <div className="m-auto p-4"><Spinner /></div>;
  }
  const Body = GROUPS.flatMap((g) => g.items).find((i) => i.page === st.page.value)!.Body;
  return (
    <div id="manageRoot" className="flex min-h-0 min-w-0 flex-1">
      <Side />
      <Body />
      <UndoDialog />
    </div>
  );
}
