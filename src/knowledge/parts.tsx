// ナレッジの画面で使う小さな部品: 種類の札、分類の札、当たった字の印、確かめる窓。
import type { ReactNode } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { tint } from "@/lib/tint";
import { cn } from "@/lib/utils";
import type { Kind, Link } from "./api";
import * as m from "./model";
import * as st from "./state";

const COLOR: Record<Kind, string> = { IDENTIFY: "--s1", METHOD: "--s6", CLASS_RULE: "--s7", WORK_RULE: "--s2" };
/** 種類の名前（MIKAGE の答えを読む前と、ダッシュボードから開いた窓では、ここの名前）。 */
const NAMES: Record<Kind, string> = { IDENTIFY: "見分け方", METHOD: "判読の要領", CLASS_RULE: "分類のルール", WORK_RULE: "運用のルール" };
export const kindName = (kind: Kind): string => m.kindOf(st.home.value, kind)?.name ?? NAMES[kind] ?? kind;
export function KindBadge({ kind, className }: { kind: Kind; className?: string }) {
  return <span className={cn("knowledgeKind inline-block shrink-0 rounded px-1.5 py-0.5 text-xs/4 font-semibold whitespace-nowrap", className)} style={tint(COLOR[kind])}>{kindName(kind)}</span>;
}

/** 分類・個体の札（押すと、その分類の記事だけに。書く画面では外すボタン）。 */
export function LinkChip({ link, onRemove, short, onClick }: { link: Link; onRemove?: () => void; short?: boolean; onClick?: () => void }) {
  const path = link.kind === "MEMBER" ? `${link.of ? `${link.of.replaceAll(" > ", " › ")} › ` : ""}${link.name}` : link.name.replaceAll(" > ", " › ");
  const look = cn("inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs", link.gone && "border-dashed text-muted-foreground");
  const words = <span className="overflow-hidden text-ellipsis whitespace-nowrap">{short ? m.lastOf(link.name) : path}{link.gone ? "（分類から削除済み）" : ""}</span>;
  if (onRemove) {
    return (
      <span className={look} title={path}>{words}
        <button type="button" aria-label={`${m.lastOf(link.name)} を外す`} title="外す" className="text-muted-foreground hover:text-foreground" onClick={onRemove}><XIcon className="size-3" /></button>
      </span>
    );
  }
  return onClick && !link.gone
    ? <button type="button" className={cn(look, "hover:bg-accent")} title={`「${path}」の記事に絞る`} onClick={onClick}>{words}</button>
    : <span className={look} title={path}>{words}</span>;
}

/** 検索で当たった字に印。 */
export function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return text;
  return m.marked(text, words).map((p, i) => (p.hit ? <mark key={i} className="rounded-[2px] bg-warning/25 text-inherit">{p.text}</mark> : p.text));
}

/** 上に出す帯（下書きあり・承認待ち・しまった記事など）と、そのボタン。 */
export function Band({ tone = "info", children, actions, label }: { tone?: "info" | "warn"; children: ReactNode; actions?: ReactNode; label?: string }) {
  return (
    <div role="status" aria-label={label} className={cn("knowledgeBand flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-2 text-sm", tone === "warn" ? "border-warning/40 bg-warning/10" : "border-primary/25 bg-accent")}>
      <div className="min-w-48 flex-1 break-words whitespace-pre-wrap">{children}</div>
      {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

/** 確かめる窓（st.sure）。 */
export function AskDialog() {
  const a = st.asking.value;
  if (!a) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) a.answer(false); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{a.title}</DialogTitle>
          <DialogDescription>{a.text}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => a.answer(false)}>キャンセル</Button>
          <Button variant={a.bad ? "destructive" : "default"} onClick={() => a.answer(true)}>{a.go}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
