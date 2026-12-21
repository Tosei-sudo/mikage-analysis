// 入力「観測記録の確認」: 確認待ち・確認中／自分に差し戻し／確認済み／すべての一覧から、確認する・確認済み・差し戻し（理由）・
// 確認をやめる（記録ごとに一言）。MIKAGE の観測記録の「記録の確認…」と同じ（書くのは MIKAGE: mikage/input/check/list・records・act・open）。
import { useEffect, useRef, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { modal, status } from "../../core/esri.js";
import { el } from "../../core/util.js";
import { written } from "../input-api";
import { type InputProps, useAct, when } from "./common";
import { unlessTyped } from "./forms";

interface Review {
  id: string;
  label: string;
  imageId: string;
  imageName: string;
  area: string;
  subjects: string[];
  state: string;
  self: boolean;
  submittedAt: number | null;
  reviewer: string;
  takenAt: number | null;
  doneAt: number | null;
  records: number;
  previous: boolean;
  holding: boolean;
  own: boolean;
}
interface Rec {
  id: string;
  name: string;
  kind: string;
  readKind: string;
  activity: string;
  by: string;
  finding: string;
  imageId: string;
  imageName: string;
}
interface Detail {
  review: Review;
  detail: string[];
  records: Rec[];
  missing: number;
}
interface Acted {
  ok: boolean;
  message?: string;
  confirm?: string;
  review: Review;
}

const WAITING = "確認待ち";

export function CheckInput({ state, wall, call }: InputProps) {
  const which = (Array.isArray(state.which) ? state.which : []) as [string, string][];
  const colors = (state.colors ?? {}) as Record<string, string>;
  const canDecide = state.canDecide === true && !wall;
  const [tab, setTab] = useState(which[0]?.[0] ?? "open");
  const [items, setItems] = useState<Review[] | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<string>("");
  const act = useAct();
  const seen = written.value.at;
  // 書いたあとの読み直しでは、開いている行を一覧から外さない（確認済み・差し戻しにすると「確認待ち・確認中」から消えるが、結果を見せておく）
  const load = (keepOpen = false) => void act.read(() => call<{ items: Review[]; more: boolean }>("list", { which: tab }), (v) => {
    setItems((before) => {
      const kept = keepOpen && open ? before?.find((x) => x.id === open) : undefined;
      if (!kept || v.items.some((x) => x.id === open)) return v.items;
      const at = before!.indexOf(kept);
      return [...v.items.slice(0, at), kept, ...v.items.slice(at)];
    });
    setMore(v.more);
  });
  useEffect(() => load(), [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const seenFirst = useRef(seen);
  useEffect(() => { if (seen !== seenFirst.current) load(true); }, [seen]); // eslint-disable-line react-hooks/exhaustive-deps
  const replace = (r: Review) => setItems((list) => (list ?? []).map((x) => (x.id === r.id ? r : x)));
  return (
    <div className="checkInput flex flex-col gap-1.5 text-sm">
      <Bar>
        <NativeSelect size="sm" value={tab} aria-label="一覧" onChange={(e) => { setTab(e.target.value); setOpen(""); setItems(null); }}>
          {which.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        <Button size="icon-sm" variant="ghost" aria-label="最新を取得" title="最新を取得" disabled={act.busy} onClick={() => load()}><RefreshCwIcon /></Button>
        {items ? <Note>{items.length}{more ? " 件以上（新しい順）" : " 件"}</Note> : null}
      </Bar>
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {!items ? (act.busy ? <Spinner className="m-auto" /> : null) : !items.length ? <Note className="py-2">該当する確認の記録なし</Note> : (
        <ul className="flex flex-col">
          {items.map((r) => (
            <li key={r.id} data-review={r.id} className="checkRow border-t">
              <button type="button" className={cn("flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 px-1 py-1 text-left hover:bg-muted/60", open === r.id && "bg-muted/60")}
                aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? "" : r.id)}>
                <Badge variant="outline" className="state font-normal text-foreground" style={{ background: colors[r.state] }}>{r.state}</Badge>
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap font-medium">{r.label}</span>
                <span className="text-xs text-muted-foreground">{[`${r.records} 件`, r.reviewer ? `確認者 ${r.reviewer}` : "", when(r.submittedAt)].filter(Boolean).join("・")}</span>
              </button>
              {open === r.id ? <ReviewDetail r={r} canDecide={canDecide} wall={wall} call={call} onChange={replace} /> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ReviewDetail({ r, canDecide, wall, call, onChange }: { r: Review; canDecide: boolean; wall: boolean; call: InputProps["call"]; onChange: (r: Review) => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [note, setNote] = useState("");
  const [findings, setFindings] = useState<Record<string, string>>({});
  const act = useAct();
  const load = () => void act.read(() => call<Detail>("records", { id: r.id }), (v) => {
    setD(v);
    // 読み直しのあいだに打った一言は残す
    setFindings((typed) => ({ ...Object.fromEntries(v.records.filter((x) => x.finding).map((x) => [x.id, x.finding])), ...typed }));
  });
  useEffect(load, [r.id, r.state]); // eslint-disable-line react-hooks/exhaustive-deps
  const holding = r.holding;
  const send = (what: string, extra: object = {}) => void act.run(async () => {
    let v = await call<Acted>("act", { id: r.id, act: what, note, findings, ...extra });
    if (!v.ok && v.confirm) {
      const yes = await modal("自分の記録の確認", [el("p", { text: v.confirm })], [{ label: "取消", value: null }, { label: "続ける", value: true, cls: "primary" }]);
      if (!yes) return;
      v = await call<Acted>("act", { id: r.id, act: what, note, findings, self: true });
    }
    if (v.message) status(v.message);
    if (what !== "take") setNote(unlessTyped(note, ""));
    onChange(v.review);
  });
  const openIn = (record = "") => void act.run(async () => {
    const v = await call<{ message?: string }>("open", { id: r.id, record });
    if (v.message) status(v.message);
  });
  return (
    <div className="reviewDetail flex flex-col gap-1.5 bg-muted/30 px-2 py-1.5">
      <div className="text-xs text-muted-foreground">
        {[r.imageName || r.imageId, r.area, r.subjects.join("・"), r.previous ? "再提出" : ""].filter(Boolean).join("　")}
      </div>
      {d?.detail.map((x) => <Note key={x} className={cn(x.startsWith("注意") && "text-warning")}>{x}</Note>)}
      {!d ? (act.busy ? <Spinner /> : null) : (
        <ul className="flex flex-col gap-0.5">
          {d.records.map((o) => (
            <li key={o.id} data-record={o.id} className="flex flex-wrap items-center gap-x-2 text-xs">
              <span className="font-medium">{o.name || o.id}</span>
              <span className="text-muted-foreground">{[o.kind, o.readKind ? `判読 ${o.readKind}` : "", o.activity, o.by].filter(Boolean).join("・")}</span>
              {holding && canDecide
                ? <Input className="h-6 min-w-32 flex-1 text-xs" value={findings[o.id] ?? ""} placeholder="一言（差し戻しの点など）" aria-label={`${o.name || o.id}への一言`} onChange={(e) => setFindings({ ...findings, [o.id]: e.target.value })} />
                : o.finding ? <span className="text-warning">「{o.finding}」</span> : null}
              {!wall && o.imageId ? <Button size="xs" variant="ghost" className="ml-auto" disabled={act.busy} onClick={() => openIn(o.id)}>開く</Button> : null}
            </li>
          ))}
          {d.missing ? <Note>見つからない記録 {d.missing} 件（消された?）</Note> : null}
        </ul>
      )}
      {holding && canDecide ? <Textarea rows={2} value={note} placeholder="メモ（差し戻しの理由は必須）" aria-label="確認のメモ" onChange={(e) => setNote(e.target.value)} /> : null}
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      <Bar>
        {canDecide && r.state === WAITING ? <Button size="sm" className="takeReview" disabled={act.busy} onClick={() => send("take")}>確認する</Button> : null}
        {canDecide && holding ? (
          <>
            <Button size="sm" className="finishReview" disabled={act.busy} onClick={() => send("done")}>確認済み</Button>
            <Button size="sm" variant="outline" className="returnReview" disabled={act.busy || !note.trim()} title={note.trim() ? undefined : "差し戻しの理由を入力"} onClick={() => send("return")}>差し戻し</Button>
            <Button size="sm" variant="ghost" disabled={act.busy} onClick={() => send("release")}>確認をやめる</Button>
          </>
        ) : null}
        {!wall && r.imageId ? <Button size="sm" variant="ghost" disabled={act.busy} onClick={() => openIn()}>MIKAGE で開く</Button> : null}
        {act.busy ? <Spinner /> : null}
      </Bar>
    </div>
  );
}
