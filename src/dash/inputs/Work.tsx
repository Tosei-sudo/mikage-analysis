// 入力「判読済み・分担」: 対象の画像（いくつでも）の判読済み（自分の印。新着画像の「判読済み」と同じ表）と分担（担当にする・保留・
// 作業中に戻す・解除。画像ごとに 1 人）。書くのは MIKAGE（mikage/input/work/status・done・take・hold・release）。
import { useEffect, useState } from "react";
import { CheckIcon } from "lucide-react";
import { Bar, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../../core/esri.js";
import { written } from "../input-api";
import { type InputProps, imageItems, useAct, when } from "./common";

interface Holder {
  who: string;
  status: string;
  mine: boolean;
  since: number | null;
  note: string;
}
interface Item {
  done: number | null;
  marked: boolean;
  holders: Holder[];
  finished: { who: string; at: number | null }[];
  mine: string;
}
interface Status {
  items: Record<string, Item>;
  user: string;
}

const HOLD = "保留";

export function WorkInput({ p, state, wall, targets, call }: InputProps) {
  const images = imageItems(p, targets);
  const [items, setItems] = useState<Record<string, Item>>({});
  const act = useAct();
  const ids = images.map((x) => x.id).join("\n");
  const marks = state.done === true;
  const shared = state.assignments === true;
  const canTake = state.canTake === true && !wall;
  const seen = written.value.at;
  useEffect(() => {
    if (!images.length) return;
    void act.read(() => call<Status>("status", { images }), (v) => setItems((before) => ({ ...before, ...v.items })));
  }, [ids, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const take = (path: string, body: object, said: string) => void act.run(async () => {
    const v = await call<Status>(path, body);
    setItems((before) => ({ ...before, ...v.items }));
    status(said);
  });
  const notDone = images.filter((x) => items[x.id] && !items[x.id].marked);
  const isDone = images.filter((x) => items[x.id]?.marked);
  return (
    <div className="workInput flex flex-col gap-1.5 text-sm">
      {!marks && !shared ? <Notice tone="warn">判読済み・分担の表が未設定（管理者に連絡: imageDone・assignments）</Notice> : null}
      <ul className="flex flex-col">
        {images.map((x) => {
          const it = items[x.id];
          const others = it?.holders.filter((h) => !h.mine) ?? [];
          return (
            <li key={x.id} data-image={x.id} className="workRow flex flex-wrap items-center gap-x-2 gap-y-1 border-t py-1">
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-medium" title={x.id}>{x.id}</span>
              {!it ? (act.busy ? <Spinner /> : <Note>取得不可</Note>) : (
                <>
                  {marks ? (
                    it.marked
                      ? (
                        <span className="inline-flex items-center gap-1">
                          <Badge variant="outline" className="doneMark border-success text-success"><CheckIcon />判読済み {when(it.done)}</Badge>
                          {!wall ? <Button size="xs" variant="ghost" disabled={act.busy} onClick={() => take("done", { images: [x], done: false }, `判読済みを取消（${x.id}）`)}>取消</Button> : null}
                        </span>
                      )
                      : wall ? <Badge variant="outline" className="font-normal text-muted-foreground">未判読</Badge>
                        : <Button size="xs" variant="outline" className="markDone" disabled={act.busy} onClick={() => take("done", { images: [x] }, `判読済み（${x.id}）`)}>判読済み</Button>
                  ) : null}
                  {shared ? (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      {others.map((h) => <Badge key={h.who} variant="secondary" className="holder font-normal" title={h.note || undefined}>{h.who}（{h.status}）</Badge>)}
                      {it.mine ? <Badge className="holder mine">自分（{it.mine}）</Badge> : null}
                      {canTake && !it.mine && !others.length ? <Button size="xs" variant="outline" className="take" disabled={act.busy} onClick={() => take("take", { image: x }, `担当にした（${x.id}）`)}>担当にする</Button> : null}
                      {canTake && it.mine ? (
                        <>
                          <Button size="xs" variant="ghost" disabled={act.busy} onClick={() => take("hold", { image: x, hold: it.mine !== HOLD }, it.mine !== HOLD ? `保留（${x.id}）` : `作業中に戻した（${x.id}）`)}>{it.mine !== HOLD ? "保留" : "作業中に戻す"}</Button>
                          <Button size="xs" variant="ghost" disabled={act.busy} onClick={() => take("release", { image: x }, `担当を解除（${x.id}）`)}>解除</Button>
                        </>
                      ) : null}
                      {it.finished.length ? <Note className="text-[11px]">完了: {it.finished.map((f) => `${f.who} ${when(f.at)}`).join("、")}</Note> : null}
                    </span>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {marks && images.length > 1 && !wall ? (
        <Bar>
          <Button size="sm" disabled={act.busy || !notDone.length} onClick={() => take("done", { images: notDone }, `判読済み ${notDone.length} 件`)}>すべて判読済み（{notDone.length}）</Button>
          <Button size="sm" variant="outline" disabled={act.busy || !isDone.length} onClick={() => take("done", { images: isDone, done: false }, `判読済みを取消 ${isDone.length} 件`)}>すべて取消</Button>
        </Bar>
      ) : null}
    </div>
  );
}
