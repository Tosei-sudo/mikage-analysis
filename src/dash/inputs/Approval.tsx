// 入力「撮像依頼の承認」: まとめ役が、自分のチーム（下のチームも）の申請中の撮像依頼を承認・差し戻し・却下（理由）。
// ほかのパネルで依頼を選べば、その依頼の状態（申請中・差し戻し…）と、決められるものを。MIKAGE の「依頼の承認…」と同じ
// （書くのは MIKAGE: mikage/input/approval/…）。中身を変えてから承認する（調整）のは MIKAGE の撮像依頼のフォームで。
import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Bar, Check, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { status } from "../../core/esri";
import { written } from "../input-api";
import { type InputProps, useAct } from "./common";
import { unlessTyped } from "./forms";

export interface Req {
  store: string;
  id: string;
  name: string;
  group: string;
  status: string;
  period: string;
  priority: string;
  requester: string;
  asked: string;
  state: string;
  overlaps?: number;
  mayDecide: boolean;
}
interface Waiting {
  allowed: boolean;
  groups: string[];
  waiting: Req[];
  notes: string[];
}

export function ApprovalInput({ state, wall, targets, call }: InputProps) {
  const decisions = (Array.isArray(state.decisions) ? state.decisions : ["承認", "差し戻し", "却下"]) as string[];
  const needsReason = (Array.isArray(state.needsReason) ? state.needsReason : []) as string[];
  const canDecide = state.canDecide === true && !wall;
  const [w, setW] = useState<Waiting | null>(null);
  const [chosen, setChosen] = useState<Req[] | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const act = useAct();
  const seen = written.value.at;
  const ids = targets.map((t) => t.id);
  const key = ids.join(",");
  // 前の頼みの答えがあとから来ても使わない
  const asked = useRef(0);
  const load = () => void act.run(async () => {
    const n = ++asked.current;
    if (ids.length) {
      const v = await call<{ requests: Req[]; missing: string[] }>("of", { ids });
      if (n !== asked.current) return;
      setChosen(v.requests);
      setMissing(v.missing ?? []);
    } else {
      setChosen(null);
      setMissing([]);
    }
    const w = await call<Waiting>("waiting");
    if (n === asked.current) setW(w);
  });
  useEffect(load, [key, seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = chosen ?? w?.waiting ?? null;
  const live = (rows ?? []).filter((r) => r.mayDecide);
  const sel = live.filter((r) => picked.has(`${r.store}\t${r.id}`));
  const flip = (r: Req, on: boolean) => {
    const next = new Set(picked);
    const k = `${r.store}\t${r.id}`;
    if (on) next.add(k);
    else next.delete(k);
    setPicked(next);
  };
  const decide = (decision: string) => void act.run(async () => {
    if (!sel.length) throw new Error("依頼を選択（左のチェック）");
    if (needsReason.includes(decision) && !note.trim()) throw new Error(`${decision}の理由を入力`);
    const stores = [...new Set(sel.map((r) => r.store))];
    const said: string[] = [];
    for (const store of stores) {
      const v = await call<{ ok: boolean; text: string }>("decide", { store, ids: sel.filter((r) => r.store === store).map((r) => r.id), decision, note });
      said.push(v.text);
    }
    // 答えを待つ間に付けたチェック・打ったコメントは残す
    const done = new Set(sel.map((r) => `${r.store}\t${r.id}`));
    setPicked((now) => new Set([...now].filter((k) => !done.has(k))));
    setNote(unlessTyped(note, ""));
    status(said.join("。"), said.some((t) => t.includes("できなかった")) ? "warn" : undefined);
  });
  return (
    <div className="approvalInput flex flex-col gap-1.5 text-sm">
      <Bar>
        <span className="text-xs font-medium">{chosen ? "選択した撮像依頼" : "承認待ち"}</span>
        <Button size="icon-xs" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={load}><RefreshCwIcon /></Button>
        {rows ? <Note>{rows.length} 件</Note> : null}
        {w?.groups.length ? <Note className="ml-auto">まとめ役: {w.groups.join("・")}</Note> : null}
      </Bar>
      {w?.notes.map((x) => <Notice key={x} tone="warn">{x}</Notice>)}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {!rows ? (act.busy ? <Spinner /> : null) : !rows.length ? (
        <Note className="py-1">
          {chosen ? "選択した依頼なし" : !w?.allowed ? "依頼の承認は撮像依頼・撮像計画の担当のみ（MIKAGE の担当）" : w.groups.length ? "承認待ちの依頼なし" : "まとめ役のチームなし（承認待ちの表示はまとめ役のみ）"}
        </Note>
      ) : (
        <ul className="requestList flex flex-col rounded border">
          {rows.map((r) => (
            <li key={`${r.store}\t${r.id}`} data-request={r.id} className="requestRow flex items-start gap-1.5 border-t px-1.5 py-1 first:border-t-0">
              {canDecide && r.mayDecide
                ? <Check checked={picked.has(`${r.store}\t${r.id}`)} onChange={(v) => flip(r, v)} label={`${r.name}を選択`} className="pt-0.5" />
                : <span className="w-4 shrink-0" />}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-1.5">
                  <span className="font-medium">{r.name}</span>
                  <Badge variant="outline" className="font-normal">{r.group || "チームなし"}</Badge>
                  {r.asked ? <span className="text-xs">{r.asked}</span> : null}
                </div>
                <div className="text-xs text-muted-foreground">
                  {[r.period, r.priority ? `優先度 ${r.priority}` : "", r.requester ? `依頼者 ${r.requester}` : "", r.overlaps ? `重なる依頼 ${r.overlaps} 件` : ""].filter(Boolean).join("　")}
                </div>
                {chosen ? <div className="text-xs">{r.state}</div> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {missing.length ? <Note>見つからない依頼: {missing.join("・")}</Note> : null}
      {canDecide && live.length ? (
        <div className="decide flex flex-col gap-1 rounded border px-2 py-1">
          <Textarea className="min-h-10 text-sm" value={note} placeholder={`理由・コメント（${needsReason.join("・")}は必須）`} aria-label="理由・コメント" onChange={(e) => setNote(e.target.value)} />
          <Bar>
            {decisions.map((d) => (
              <Button key={d} size="sm" variant={d === "承認" ? "default" : "outline"} disabled={act.busy || !sel.length} onClick={() => decide(d)}>{d}</Button>
            ))}
            <Note>{sel.length ? `${sel.length} 件を選択` : "依頼を選択"}</Note>
            <Note className="ml-auto">内容を変更して承認（調整）する場合は MIKAGE を使用</Note>
          </Bar>
        </div>
      ) : null}
    </div>
  );
}
