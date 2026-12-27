// 計画（スプリント・リリース）の残りの推移（バーンダウン）。計画の画面とレポートで使う。
import { useEffect, useMemo, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Problem } from "@/components/app";
import { ask, type Plan } from "../api";
import { messageOf } from "../more/base";
import { call, now, rows } from "../state";
import { TicketChart } from "./TicketChart";
import { type Burn, burnOption, burnSheet } from "./charts";

export function Burndown({ plan, bare = true }: { plan: Plan; bare?: boolean }) {
  const [got, setGot] = useState<Burn | null>(null);
  const [why, setWhy] = useState("");
  const [hours, setHours] = useState(false);
  // 入っているチケットの状態・見積もりが変わったら読み直す
  const key = rows.value.filter((r) => r.sprint === plan.id || r.release === plan.id).map((r) => `${r.id}:${r.stateClass}:${r.estimate}`).join("|");
  useEffect(() => {
    let on = true;
    const timer = setTimeout(() => {
      call<Burn>(ask("burndown", { plan: plan.id })).then((v) => { if (on) { setGot(v); setWhy(""); } }, (e) => { if (on) setWhy(messageOf(e)); });
    }, got ? 800 : 0);
    return () => { on = false; clearTimeout(timer); };
  }, [plan.id, plan.start, plan.end, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const option = useMemo(() => (got ? burnOption(got, hours, now.peek()) : () => ({})), [got, hours]);
  if (why) return <Problem>{why}</Problem>;
  if (!got) return <Spinner className="m-auto" />;
  return (
    <TicketChart title="残りの推移" about={`${plan.name}・全 ${got.total} 件のうち完了 ${got.done} 件`} bare={bare} height={200} option={option} sheet={burnSheet(got)}
      empty={got.days.length ? undefined : "始まりか終わりの日なし。計画の「編集…」で指定すると表示"}
      actions={(
        <ToggleGroup type="single" variant="outline" size="sm" value={hours ? "hours" : "count"} aria-label="数えるもの" onValueChange={(v) => { if (v) setHours(v === "hours"); }}>
          <ToggleGroupItem value="count" className="h-6 px-2 text-xs">件数</ToggleGroupItem><ToggleGroupItem value="hours" className="h-6 px-2 text-xs">時間</ToggleGroupItem>
        </ToggleGroup>
      )} />
  );
}
