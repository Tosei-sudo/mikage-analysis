// 版: 公開した版の一覧（「版 n ▾」）と、1 つの版の窓（前の版との違い・全文・この版の中身で編集）。承認するときの、間に入った版の窓も。
import { useEffect, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Problem } from "@/components/app";
import { timeText } from "../core/zone";
import type { Figure, Revision, Whole } from "./api";
import { Body } from "./Blocks";
import { Diff } from "./Diff";
import * as st from "./state";
import { startEdit } from "./writing";

/** 「違い」と「全文」の切り替え。 */
export function DiffOrAll({ value, onChange }: { value: "diff" | "all"; onChange: (v: "diff" | "all") => void }) {
  return (
    <ToggleGroup type="single" variant="outline" size="sm" aria-label="表示" value={value} onValueChange={(v) => { if (v) onChange(v as "diff" | "all"); }}>
      <ToggleGroupItem value="diff" className="px-3 text-xs">違い</ToggleGroupItem>
      <ToggleGroupItem value="all" className="px-3 text-xs">全文</ToggleGroupItem>
    </ToggleGroup>
  );
}

export function VersionMenu({ w }: { w: Whole }) {
  const [shown, setShown] = useState<Revision | null>(null);
  if (!w.article) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm" title="公開した版と、その違い">版 {w.article.revision}<ChevronDownIcon className="opacity-50" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-96 w-80 overflow-y-auto">
          {w.revisions.map((r) => (
            <DropdownMenuItem key={r.id} className="flex-col items-start gap-0.5" onSelect={() => setShown(r)}>
              <span className="flex w-full items-baseline gap-2"><b>版 {r.revision}</b><span className="text-xs text-muted-foreground">{r.at === null ? "" : timeText(r.at)}・{st.nameOf(r.by)}</span></span>
              {r.note ? <span className="line-clamp-2 text-xs text-muted-foreground">{r.note}</span> : null}
            </DropdownMenuItem>
          ))}
          {w.revisions.length ? null : <div className="px-2 py-2 text-xs text-muted-foreground">版の記録なし</div>}
        </DropdownMenuContent>
      </DropdownMenu>
      {shown ? <VersionDialog key={shown.id} w={w} rev={shown} onClose={() => setShown(null)} /> : null}
    </>
  );
}

const EMPTY = { kind: "IDENTIFY", title: "", summary: "", links: [], reviewMonths: 0, level: "", body: "" } as const;
function VersionDialog({ w, rev, onClose }: { w: Whole; rev: Revision; onClose: () => void }) {
  const before = w.revisions.find((r) => r.revision < rev.revision);
  const [show, setShow] = useState<"diff" | "all">(before ? "diff" : "all");
  const [got, setGot] = useState<{ now: Revision; was: Revision | null } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let on = true;
    Promise.all([st.revisionOf(rev.article, rev.revision), before ? st.revisionOf(rev.article, before.revision) : null])
      .then(([now, was]) => { if (on) setGot({ now, was }); }, (e: Error) => { if (on) setError(e.message); });
    return () => { on = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = rev.revision === w.article?.revision;
  const figures = new Map(w.figures.map((f): [string, Figure] => [f.id, f]));
  const decided = rev.decidedBy ? `・承認 ${st.nameOf(rev.decidedBy)}` : "";
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>版 {rev.revision}{latest ? "（公開中）" : ""}</DialogTitle>
          <DialogDescription>{rev.at === null ? "" : timeText(rev.at)}・{st.nameOf(rev.by)}{decided}{rev.note ? `・${rev.note}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3">
          <DiffOrAll value={show} onChange={setShow} />
          <span className="text-xs text-muted-foreground">{show === "diff" ? (before ? `版 ${before.revision} との違い` : "はじめの版") : ""}</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {error ? <Problem>{error}</Problem> : !got ? <Spinner className="m-6" />
            : show === "diff" ? <Diff before={got.was ?? { ...EMPTY, links: [] }} after={got.now} />
              : <><h2 className="mb-2 text-xl font-bold">{got.now.title}</h2><Body text={got.now.body ?? ""} summary={got.now.summary} around={{ figures, onArticle: (id) => { onClose(); void st.openArticle(id); } }} /></>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>閉じる</Button>
          {latest || !w.article || w.article.archived || w.mine?.state === "WAITING" ? null : <Button disabled={!got} title="この版の中身から書き始める。公開すると、この中身に戻る" onClick={() => { onClose(); void startEdit(w, got!.now); }}>この版の中身で編集</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 承認しようとしたら、提出のあとに別の版が公開されていた。 */
export function LateDialog() {
  const v = st.late.value;
  if (!v) return null;
  const close = () => { st.late.value = null; };
  const { conflict: c, rev } = v;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>提出のあとに、版 {c.revision} が公開済み</DialogTitle>
          <DialogDescription>{st.nameOf(c.by)}{c.at === null ? "" : `・${timeText(c.at)}`}{c.note ? `・${c.note}` : ""}。承認すると、{st.nameOf(rev.by)} の版がその上に重なる（版 {c.revision} は残る）</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close}>違いを見直す</Button>
          <Button onClick={() => void st.decide(rev, "approve", v.note, true)}>重ねて承認</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
