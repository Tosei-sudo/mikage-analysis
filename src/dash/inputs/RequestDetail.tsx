// 部品「撮像依頼の詳細」: ほかのパネル（撮像依頼の有効・無効のボード・表・地図）で選んだ撮像依頼の中身を、MIKAGE のフォーム・
// 「依頼の承認…」と同じ言葉で（mikage/input/request_detail/detail）。見るだけ。いくつも選んだら上の欄でその中から選ぶ。
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { written } from "../input-api";
import { type InputProps, useAct, when } from "./common";

interface Detail {
  found: boolean;
  id?: string;
  request?: { store: string; id: string; name: string; group: string; status: string; state: string; asked: string; requester: string; overlaps?: number };
  items?: [string, string][];
  adjusted?: string;
  overlaps?: { id: string; name: string; group: string; status: string }[];
  records?: { action: string; by: string; at: number | null; note: string; changes: string }[];
  approvals?: boolean;
}

/** 状態の色（MIKAGE の撮像依頼の一覧と同じ見当）。 */
const TONES: Record<string, string> = {
  申請中: "border-amber-300 bg-amber-50 text-amber-800",
  差し戻し: "border-orange-300 bg-orange-50 text-orange-800",
  有効: "border-green-300 bg-green-50 text-green-800",
  停止: "border-zinc-300 bg-zinc-100 text-zinc-700",
  却下: "border-red-300 bg-red-50 text-red-700",
  完了: "border-sky-300 bg-sky-50 text-sky-800",
};

export function RequestDetailInput({ targets, call }: InputProps) {
  const [d, setD] = useState<Detail | null>(null);
  const act = useAct();
  const id = targets[0]?.id ?? "";
  const seen = written.value.at;
  const asked = useRef(0);
  useEffect(() => {
    if (!id) {
      setD(null);
      return;
    }
    void act.run(async () => {
      const n = ++asked.current;
      const v = await call<Detail>("detail", { id });
      if (n === asked.current) setD(v);
    });
  }, [id, seen]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!id) return <Note className="py-1">他のパネル（撮像依頼の有効・無効・表・地図）か、上の欄で依頼を選択</Note>;
  if (act.error) return <Notice tone="bad">{act.error}</Notice>;
  if (!d || (d.request && d.request.id !== id && act.busy)) return <Spinner />;
  if (!d.found || !d.request) return <Note className="py-1">依頼「{id}」なし（削除済みの可能性）</Note>;
  const r = d.request;
  return (
    <div className="requestDetail flex flex-col gap-2 text-sm">
      <div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-base font-medium">{r.name}</span>
          <Badge variant="outline" className={cn("font-normal", TONES[r.status])}>{r.status}</Badge>
          {act.busy ? <Spinner className="size-3" /> : null}
        </div>
        {r.state && r.state !== r.status ? <div className="detailState text-xs text-muted-foreground">{r.state}</div> : null}
        {r.asked && r.status === "申請中" ? <div className="text-xs">申請: {r.asked}</div> : null}
      </div>
      <dl className="detailItems grid grid-cols-[6.5rem_1fr] gap-x-2 gap-y-1">
        {(d.items ?? []).map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {d.adjusted ? (
        <div>
          <div className="text-xs font-medium">まとめ役が変更した内容</div>
          <div className="text-xs">{d.adjusted}</div>
        </div>
      ) : null}
      <div>
        <div className="text-xs font-medium">重なる依頼 <span className="font-normal text-muted-foreground">{(d.overlaps ?? []).length} 件</span></div>
        {(d.overlaps ?? []).map((x) => <div key={x.id} className="text-xs">{x.name}（{[x.group, x.status].filter(Boolean).join("・")}）</div>)}
      </div>
      {d.approvals ? (
        <div>
          <div className="text-xs font-medium">承認の記録</div>
          {(d.records ?? []).length ? (
            <ol className="detailRecords flex flex-col gap-0.5">
              {(d.records ?? []).map((x, i) => (
                <li key={i} className="border-l-2 pl-2 text-xs">
                  <span className="font-medium">{x.action}</span>　{[x.by, when(x.at)].filter(Boolean).join(" ")}
                  {x.note ? <span className="text-muted-foreground">・理由: {x.note}</span> : null}
                  {x.changes ? <span className="text-muted-foreground">・変更: {x.changes}</span> : null}
                </li>
              ))}
            </ol>
          ) : <Note className="text-xs">記録なし</Note>}
        </div>
      ) : null}
    </div>
  );
}
