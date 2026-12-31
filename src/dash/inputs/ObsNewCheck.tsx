// 入力「観測記録の作成」の、書く前の聞き返し（AskBox）・点検で見つかったこと（CheckBox）・下の担当と「点検して完了」（WorkBar）。
import { useEffect, useState } from "react";
import { CheckCheckIcon, MonitorIcon } from "lucide-react";
import { Bar, Check, Note } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { timeText } from "../../core/zone";
import { titleOf } from "../../obs/title";
import * as rec from "../recording";
import { type InputProps, useAct } from "./common";
import { ClassAsk } from "./ObsNewAi";
import type { AiSay } from "./obs-new-ai";
import { type Checked, type Finding, type Rec, type WorkRow, type WorkState, workText } from "./obs-new";

export type Answer = { across?: "whole" | "split"; twice?: "over" | "second" };
export interface Ask {
  what: "across" | "twice" | "open" | "classes";
  text: string;
  record?: Rec | null;
  work?: WorkState;
  /** 分類体系にない AI のクラス名。 */
  names?: { name: string; count: number }[];
}
/** 点検の答え（text: やり直したわけ）。 */
export type Finished = { ok: boolean; said?: string; check?: Checked; text?: string; work: WorkState };

export function AskBox({ ask, busy, answer, back, kinds, ai, classes, call, act, closed }: {
  ask: Ask; busy: boolean; answer: (a: Answer) => void; back: () => void; kinds: string[]; ai: AiSay; classes: (kinds: Record<string, string>) => void;
  call: InputProps["call"]; act: ReturnType<typeof useAct>; closed: (w: WorkState) => void;
}) {
  const button = (label: string, cls: string, go: () => void, main = false) => <Button size="xs" variant={main ? "default" : "outline"} className={cls} disabled={busy} onClick={go}>{label}</Button>;
  return (
    <div role="alertdialog" aria-label="保存前の確認" className="obsNewAsk flex flex-col gap-1.5 rounded-md border border-warning/60 bg-warning/10 p-2">
      <div className="font-medium whitespace-pre-wrap">{ask.text}</div>
      {ask.what === "twice" && ask.record ? <Note>{[titleOf(ask.record.kind, ask.record.name), ask.record.activity, ask.record.confidence, ask.record.by].filter(Boolean).join("・")}</Note> : null}
      {ask.what === "open" && ask.work ? <OpenWork rows={ask.work.open} busy={busy} ai={ai} call={call} act={act} closed={closed} /> : null}
      {ask.what === "classes" ? <ClassAsk names={ask.names ?? []} kinds={kinds} busy={busy} go={classes} back={back} /> : null}
      {ask.what === "classes" ? null : <Bar>
        {ask.what === "across" ? <>{button("すべての記録を変更", "acrossWhole", () => answer({ across: "whole" }), true)}{button("別の対象物に分ける", "acrossSplit", () => answer({ across: "split" }))}</> : null}
        {ask.what === "twice" ? <>{button("既存の記録を更新", "twiceOver", () => answer({ twice: "over" }), true)}{button("2 件目として記録", "twiceSecond", () => answer({ twice: "second" }))}</> : null}
        {button("入力に戻る", "askBack", back)}
      </Bar>}
    </div>
  );
}

/** 自分のほかの画像の担当（点検して完了するか、担当を解除する。すべて終えたら続きを保存する）。 */
function OpenWork({ rows, busy, ai, call, act, closed }: { rows: WorkRow[]; busy: boolean; ai: AiSay; call: InputProps["call"]; act: ReturnType<typeof useAct>; closed: (w: WorkState) => void }) {
  const [left, setLeft] = useState(rows);
  const [found, setFound] = useState<{ image: string; check: Checked } | null>(null);
  const [why, setWhy] = useState("");
  const done = (row: WorkRow, w: WorkState) => {
    const next = left.filter((x) => x.image !== row.image);
    setLeft(next);
    setFound(null);
    setWhy("");
    if (!next.length) closed({ ...w, mine: "", open: [] });
  };
  const finish = (row: WorkRow, sure = false, keep: Record<string, string> = {}) => void act.run(async () => {
    const v = await call<Finished>("finish", { image: { id: row.image }, ai, ...(sure ? { sure: true, why: why.trim(), keep } : {}) });
    if (v.ok) done(row, v.work);
    else if (v.check) setFound({ image: row.image, check: { ...v.check, note: v.text } });
  });
  const release = (row: WorkRow) => void act.run(async () => done(row, (await call<{ work: WorkState }>("release", { image: { id: row.image } })).work));
  return (
    <ul className="openWork flex flex-col gap-1">
      {left.map((x) => (
        <li key={x.image} data-image={x.image} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{x.name}{x.time === null ? "" : `（${timeText(x.time)}）`}・{x.status}</span>
            <Button size="xs" disabled={busy || found?.image === x.image} onClick={() => finish(x)}>点検して完了</Button>
            <Button size="xs" variant="outline" disabled={busy} onClick={() => release(x)}>担当を解除</Button>
          </div>
          {found?.image === x.image ? <CheckBox check={found.check} why={why} setWhy={setWhy} busy={busy} finish={(keep) => finish(x, true, keep)} back={() => setFound(null)} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** 点検で見つかったことと、AI の一致で継続にするもの（確信度の低い順。違うものは外す）。 */
export function CheckBox({ check, why, setWhy, busy, finish, back, show }: {
  check: Checked; why: string; setWhy: (v: string) => void; busy: boolean; finish: (keep: Record<string, string>) => void; back: () => void; show?: (x: Finding) => void;
}) {
  const matches = check.matches ?? [];
  const [out, setOut] = useState<Set<string>>(new Set());
  useEffect(() => setOut(new Set()), [check]);
  const kept = matches.filter((m) => !out.has(m.object));
  const warned = check.findings.length + check.skipped.length > 0;
  return (
    <div className="obsNewCheck flex flex-col gap-1 rounded-md border border-warning/60 bg-warning/10 p-2">
      {check.note ? <div className="obsNewCheckNote font-medium text-warning">{check.note}</div> : null}
      <div className="font-medium">{check.summary}</div>
      {matches.length ? (
        <div className="obsNewSettled rounded-md border border-green-700/50 bg-green-700/5 p-1.5">
          <Check checked={kept.length === matches.length} disabled={busy} onChange={(v) => setOut(v ? new Set() : new Set(matches.map((m) => m.object)))}>
            <b>AI の一致で継続にする {kept.length} 件</b>
          </Check>
          <Note>確信度の低い順。違うものはチェックを外す（外した対象物は未処理のまま）。活動・備考は付かない</Note>
          <ul className="max-h-40 overflow-auto">
            {matches.map((m) => (
              <li key={m.object} data-thing={m.object} className="flex items-center gap-1.5 py-0.5 text-xs">
                <Check checked={!out.has(m.object)} disabled={busy} label={`${titleOf(m.kind, m.name)} を継続にする`} onChange={(v) => { const next = new Set(out); if (v) next.delete(m.object); else next.add(m.object); setOut(next); }} />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{m.text}</span>
                <Button size="xs" variant="ghost" className="h-5" onClick={() => rec.look({ lon: m.lon, lat: m.lat, length: null })}>画像で表示</Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul className="max-h-40 overflow-auto">
        {check.findings.map((x, i) => (
          <li key={i} className="flex items-start gap-1.5 py-0.5 text-xs">
            <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">{x.label}</Badge>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{x.text}</span>
            {show && (x.records.length || x.lon !== null) ? <Button size="xs" variant="ghost" className="h-5" onClick={() => show(x)}>表示</Button> : null}
          </li>
        ))}
        {check.skipped.map((x) => <li key={x} className="py-0.5 text-xs text-muted-foreground">未点検: {x}</li>)}
      </ul>
      <Bar>
        {warned || out.size ? <Input className="h-7 min-w-40 flex-1 text-xs" value={why} aria-label="このまま完了する理由" placeholder="このまま完了する理由（任意）" onChange={(e) => setWhy(e.target.value)} /> : null}
        <Button size="xs" className="finishAnyway" disabled={busy} onClick={() => finish(Object.fromEntries(kept.map((m) => [m.object, m.tag])))}>{kept.length ? `${kept.length} 件を継続して完了` : "このまま完了"}</Button>
        <Button size="xs" variant="outline" disabled={busy} onClick={back}>戻って修正</Button>
      </Bar>
    </div>
  );
}

/** この画像の担当と「担当を解除」「QGIS で開く」「点検して完了」。own: この画像に自分の記録がある。 */
export function WorkBar({ work, user, off, typed, checking, own, release, openInQgis, finish }: {
  work: WorkState; user: string; off: boolean; typed: boolean; checking: boolean; own: boolean; release: () => void;
  /** 記録を開いているときは null（フォームの側に出る）。 */
  openInQgis: (() => void) | null;
  finish: () => void;
}) {
  return (
    <Bar>
      {work.on ? <Badge variant={work.mine ? "default" : "outline"} className="obsNewWork">{workText(work)}</Badge> : null}
      {work.open.length ? <Note title={work.open.map((x) => x.name).join("\n")}>他に担当中 {work.open.length} 件</Note> : null}
      <span className="ml-auto" />
      {work.on && work.mine && !own ? <Button size="sm" variant="ghost" className="releaseObsNew" disabled={off} onClick={release}>担当を解除</Button> : null}
      {openInQgis ? <Button size="sm" variant="ghost" disabled={off} onClick={openInQgis} title="この画像を QGIS の観測記録で開く"><MonitorIcon />QGIS で開く</Button> : null}
      {work.on ? (
        <Button size="sm" className="finishObsNew bg-green-700 text-white hover:bg-green-800" disabled={off || !work.mine || typed || checking} onClick={finish}
          title={typed ? "入力中の記録の保存か取消が必要" : work.mine ? `担当 ${user} の記録を点検し、注意がなければ完了` : "この画像は自分の担当外（記録すると自分の担当になる）"}>
          <CheckCheckIcon />点検して完了
        </Button>
      ) : null}
    </Bar>
  );
}
