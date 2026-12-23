// ダッシュボードの「承認してから公開」の画面: 確認用と公開中の切り替え・申請と承認の帯・公開中との違いの欄・パネルの印・一覧の札
// （決まりは review.ts、動きは review-state.ts。書くのは MIKAGE）と、見ている画面に新しい版があるときの帯（watch.ts）。
import { useEffect, useState } from "react";
import { CheckIcon, CircleAlertIcon, EllipsisIcon, EyeIcon, RefreshCwIcon, SendIcon, Undo2Icon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { lead, whose } from "./together";
import type { DashItem, Panel } from "./model";
import { type Check, type ChangeRow, type Mark, MARK_LABEL } from "./review";
import * as rs from "./review-state";
import { canSave } from "./sharing";
import * as st from "./state";
import * as talk from "./talk-state";
import { goTo } from "./TalkPane";
import * as watch from "./watch";

const BAR = "flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-1.5 text-sm";
const CALM = "border-primary/30 bg-primary/10";
const WARN = "border-warning/40 bg-warning/10";
/** 変更・追加などの色（帯の札・パネルの印・欄で同じ）。 */
const MARK_TONE: Record<Mark, string> = {
  added: "bg-success/15 text-success", changed: "bg-warning/15 text-warning", removed: "bg-destructive/10 text-destructive", moved: "bg-muted text-muted-foreground",
};

const MarkBadge = ({ mark, className }: { mark: Mark; className?: string }) => (
  <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[11px] leading-none font-medium", MARK_TONE[mark], className)}>{MARK_LABEL[mark]}</span>
);

// ---- 確認用と公開中 ------------------------------------------------------------------------------------

/** 題の横の「確認用｜公開中」（確認用があるとき。編集中は切り替えられない）。 */
export function DraftSwitch() {
  const it = st.item.value;
  if (!it || (!it.draftOf && !it.draft)) return null;
  if (st.editing.value) return it.draftOf ? <Badge id="dashDraft" className="font-medium" title="保存しても、公開するまで公開中は変わらない">確認用</Badge> : null;
  if (st.viewing.value) return null;
  const on = Boolean(it.draftOf);
  const go = (id: string) => void st.openSame(id);
  const side = (label: string, active: boolean, id: string, title: string) => (
    <button type="button" aria-pressed={active} title={title} disabled={st.opening.value || Boolean(st.writing.value)} onClick={active ? undefined : () => go(id)}
      className={cn("rounded-[5px] px-2 py-0.5 whitespace-nowrap", active ? "bg-background font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground")}>{label}</button>
  );
  return (
    <span id="dashDraft" role="group" aria-label="確認用と公開中の切り替え" data-screen-only className="inline-flex shrink-0 items-center rounded-md bg-muted p-0.5 text-xs">
      {side("確認用", on, it.draft?.id ?? it.id, "公開前の中身（編集できる人が確認）")}
      {side("公開中", !on, it.draftOf ?? it.id, "全員が見ている中身")}
    </span>
  );
}

/** 一覧の札（編集できる人にだけ）。 */
export function DraftBadge({ it }: { it: DashItem }) {
  const d = it.draft;
  if (!d) return null;
  if (d.asked?.state === "asked") return <Badge className="draftBadge" title={`${d.asked.by} が公開を申請 ${rs.at(d.asked.at)}`}>公開を申請中</Badge>;
  if (d.asked) return <Badge variant="outline" className="draftBadge border-warning/40 bg-warning/10 text-warning" title={`${d.asked.returnedBy} が差し戻し ${rs.at(d.asked.returnedAt)}: ${d.asked.note}`}>差し戻し</Badge>;
  return <Badge variant="outline" className="draftBadge" title={`確認用を保存 ${rs.at(d.updated)} ${d.updatedBy}`}>確認用あり</Badge>;
}

// ---- 帯 --------------------------------------------------------------------------------------------

/** 確認用の状態を 1 文で。 */
function stateText(it: DashItem): string {
  const a = it.asked;
  if (!a) return `公開前の確認用（${rs.at(it.updated)}${it.updatedBy ? ` ${it.updatedBy}` : ""} 保存）。公開するまで公開中は変わらない`;
  if (a.state === "returned") return `${a.returnedBy} が差し戻し（${rs.at(a.returnedAt)}）: ${a.note}`;
  const own = rs.can.value.unask && !rs.can.value.approve;
  return own ? `公開を申請中（${rs.at(a.at)}）。承認できるのは、ほかの「編集できる」人` : `${a.by} が公開を申請（${rs.at(a.at)}）${a.note ? `: ${a.note}` : ""}`;
}

/** 確認用を見ている間の帯（申請・承認・差し戻し）。編集中は、申請が取り消しになるときだけ。 */
export function ReviewBar() {
  const it = st.item.value;
  if (!it?.draftOf) return null;
  if (st.editing.value) {
    return it.asked?.state !== "asked" ? null : (
      <div className={cn("reviewBar", BAR, WARN)} role="status" data-screen-only>
        <CircleAlertIcon className="size-4 text-warning" />
        <span>{it.asked.by} が公開を申請中。保存すると申請は取り消し（もう一度申請が必要）</span>
      </div>
    );
  }
  if (!talk.reviewing.value) return null;
  const can = rs.can.value;
  const rows = rs.rows.value;
  const busy = Boolean(st.writing.value) || st.opening.value;
  const open = talk.shownPane.value === "review";
  const returned = it.asked?.state === "returned";
  const same = rows?.length === 0;
  return (
    <div className={cn("reviewBar", BAR, returned ? WARN : CALM)} role="status" data-state={it.asked?.state ?? "draft"} data-screen-only>
      {returned ? <Undo2Icon className="size-4 shrink-0 text-warning" /> : it.asked ? <SendIcon className="size-4 shrink-0 text-primary" /> : <EyeIcon className="size-4 shrink-0 text-primary" />}
      <span className="min-w-0 flex-1 basis-64 break-words">{stateText(it)}</span>
      <Button id="reviewDiff" variant="outline" size="xs" aria-pressed={open} className={cn(open && "bg-accent")} title="公開中との違い・自動の点検" onClick={() => talk.openPane(open ? "" : "review")}>
        {rows ? (same ? "変更なし" : `変更 ${rows.length} か所`) : rs.publishedError.value ? "公開中を読めない" : <><Spinner className="size-3" />公開中と比較中</>}
      </Button>
      {can.unask && !can.approve ? <Button id="reviewUnask" variant="outline" size="xs" disabled={busy} onClick={() => void rs.unask()}>申請を取り消す</Button> : null}
      {can.ask ? <Button id="reviewAsk" size="xs" disabled={busy || !rows || same} title={same ? "公開中と同じ" : "ほかの「編集できる」人が承認すると公開"} onClick={() => { rs.writingNote.value = "ask"; }}>公開を申請…</Button> : null}
      {can.approve ? (
        <>
          <Button id="reviewReturn" variant="outline" size="xs" disabled={busy} onClick={() => { rs.writingNote.value = "return"; }}>差し戻し…</Button>
          <Button id="reviewPublish" size="xs" disabled={busy || !rows} onClick={() => void rs.publish()}>{st.writing.value === "review" ? <Spinner className="size-3" /> : <CheckIcon />}承認して公開</Button>
        </>
      ) : null}
      {canSave(it) ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button id="reviewMore" variant="ghost" size="icon-xs" aria-label="確認用の操作" disabled={busy}><EllipsisIcon /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {can.alone ? <DropdownMenuItem id="reviewAlone" disabled={!rows || same} title="急ぎのとき。作成者だけ（変更履歴に残る）" onSelect={() => void rs.publish(true)}>承認なしで公開…</DropdownMenuItem> : null}
            <DropdownMenuItem id="reviewDrop" variant="destructive" onSelect={() => void st.removeNow()}>確認用を削除…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

/** 見ている画面に、新しい版があるとき。 */
export function NewerBar() {
  const n = watch.newer.value;
  const it = st.item.value;
  if (!n || !it || n.id !== it.id) return null;
  const by = n.user ? `${lead(n.user)}${whose(n.user)}` : "";
  return (
    <div className={cn("newerBar", BAR, CALM)} role="status" data-screen-only>
      <RefreshCwIcon className="size-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 basis-64">{n.what === "newer" ? `見ている間に${by}版 ${n.revision} を${it.draftOf || it.publishing !== "review" ? "保存" : "公開"}（${rs.at(n.at)}）`
        : it.draftOf ? "この確認用は公開済み（か削除済み）" : "このダッシュボードは削除済み"}</span>
      {n.what === "newer" || it.draftOf ? (
        <Button id="takeNewer" variant="outline" size="xs" disabled={st.opening.value} title="期間・条件・選択はそのまま" onClick={() => void watch.take(n)}>{n.what === "newer" ? "新しい版にする" : "公開中を開く"}</Button>
      ) : null}
      <Button variant="ghost" size="icon-xs" aria-label="新しい版の知らせを閉じる" onClick={() => { watch.newer.value = null; }}><XIcon /></Button>
    </div>
  );
}

// ---- 違いの欄 ------------------------------------------------------------------------------------------

/** パネルの題の行の印（違いの欄を開いている間だけ）。 */
export function PanelMark({ p }: { p: Panel }) {
  const mark = rs.marks.value.get(p.id);
  return mark ? <MarkBadge mark={mark} className="panelMark" /> : null;
}
/** パネルの枠の色（重ねたパネルは、どれかに印があれば）。 */
export const markRing = (panels: Panel[]): string => {
  const got = panels.map((p) => rs.marks.value.get(p.id)).find(Boolean);
  return got === "added" ? "border-success ring-2 ring-success/50" : got === "changed" ? "border-warning ring-2 ring-warning/50" : "";
};

const RowText = ({ r }: { r: { text: string; panel?: string } }) => (r.panel
  ? <button type="button" className="min-w-0 text-left break-words hover:underline" title="このパネルを見る" onClick={() => goTo(r.panel!)}>{r.text}</button>
  : <span className="min-w-0 break-words">{r.text}</span>);

function Changes({ rows }: { rows: ChangeRow[] }) {
  if (!rows.length) return <Note>変更なし（公開中と同じ）</Note>;
  return <ul className="reviewRows flex flex-col gap-1.5 text-sm">{rows.map((r, i) => <li key={i} className="flex items-start gap-2" data-mark={r.mark}><MarkBadge mark={r.mark} className="mt-0.5" /><RowText r={r} /></li>)}</ul>;
}

const Checks = ({ list }: { list: Check[] }) => (
  <ul className="reviewChecks flex flex-col gap-1.5 text-sm">
    {list.map((c, i) => (
      <li key={i} className="flex items-start gap-2" data-ok={c.ok}>
        {c.ok ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-label="問題なし" /> : <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-label="確認が必要" />}
        <RowText r={c} />
      </li>
    ))}
  </ul>
);

const Head = ({ children }: { children: string }) => <h4 className="text-xs font-semibold text-muted-foreground">{children}</h4>;

/** 右の欄「公開中との違い」。 */
export function ReviewPane() {
  const it = st.item.value;
  if (talk.shownPane.value !== "review" || !it) return null;
  const rows = rs.rows.value;
  const checks = rs.checks.value;
  const a = it.asked;
  return (
    <aside aria-label="公開の確認" data-screen-only className="reviewPane flex w-80 shrink-0 flex-col gap-4 overflow-auto border-l bg-background p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">公開の確認</h3>
        <Button variant="ghost" size="icon-xs" aria-label="公開の確認の欄を閉じる" onClick={() => talk.openPane("")}><XIcon /></Button>
      </div>
      {a ? (
        <section className="flex flex-col gap-1.5">
          <Head>{a.state === "asked" ? "公開の申請" : "差し戻し"}</Head>
          <div className="text-sm">{a.state === "asked" ? a.by : a.returnedBy} <span className="text-xs text-muted-foreground tabular-nums">{rs.at(a.state === "asked" ? a.at : a.returnedAt)}</span></div>
          {a.note ? <p className="reviewNote rounded-md bg-muted px-2.5 py-1.5 text-sm break-words whitespace-pre-wrap">{a.note}</p> : null}
        </section>
      ) : null}
      <section className="flex flex-col gap-1.5">
        <Head>公開中との違い</Head>
        {rows ? <Changes rows={rows} /> : rs.publishedError.value ? <Notice tone="warn">公開中を読めない: {rs.publishedError.value}</Notice> : <Spinner className="mx-auto" />}
      </section>
      <section className="flex flex-col gap-1.5">
        <Head>自動の点検</Head>
        {checks ? <Checks list={checks} /> : <Note><Spinner className="mr-1 inline size-3" />パネルを読み込み中</Note>}
        <Note>見ている人の権限と、今の期間・条件での結果</Note>
      </section>
    </aside>
  );
}

// ---- メモの窓 ------------------------------------------------------------------------------------------

const NOTE_MAX = 500;

/** 「公開を申請…」「差し戻し…」の窓。 */
export function ReviewDialog() {
  const how = rs.writingNote.value;
  const it = st.item.value;
  const [note, setNote] = useState("");
  useEffect(() => { if (how) setNote(""); }, [how]);
  if (!how || !it?.draftOf) return null;
  const close = () => { rs.writingNote.value = ""; };
  const asking = how === "ask";
  const busy = Boolean(st.writing.value);
  const bad = asking ? (rs.checks.value ?? []).filter((c) => !c.ok) : [];
  const go = async () => { if (await (asking ? rs.ask(note.trim()) : rs.sendBack(note.trim()))) close(); else if (!st.item.peek()?.draftOf) close(); };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent id="reviewDialog" className="gap-3 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="pr-6">{asking ? "公開を申請" : "差し戻し"}</DialogTitle>
          <DialogDescription>{asking ? `「${it.title}」の確認用（変更 ${rs.rows.value?.length ?? 0} か所）の公開を申請。ほかの「編集できる」人が承認すると、全員に反映` : `「${it.title}」の公開を見送り、${it.asked?.by ?? "申請した人"} に理由を伝える（確認用は残る）`}</DialogDescription>
        </DialogHeader>
        {bad.length ? <Notice tone="warn">{`自動の点検: ${bad.map((c) => c.text).join("、")}`}</Notice> : null}
        <Textarea autoFocus rows={3} maxLength={NOTE_MAX} value={note} aria-label={asking ? "申請のメモ" : "差し戻しの理由"} placeholder={asking ? "メモ（見てほしいところなど。なくてもよい）" : "理由"} onChange={(e) => setNote(e.target.value)} />
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close}>やめる</Button>
          <Button id="reviewGo" size="sm" disabled={busy || (!asking && !note.trim())} onClick={() => void go()}>{busy ? <Spinner /> : null}{asking ? "申請" : "差し戻し"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
