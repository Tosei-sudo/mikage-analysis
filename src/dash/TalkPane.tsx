// ダッシュボードの右の欄「コメント」「変更履歴」と、それを開くボタン・パネルの印・前の版を見ている間の帯
// （決まりは comments.ts・revisions.ts、動きは talk-state.ts。書くのは MIKAGE）。
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { HistoryIcon, MessageCircleIcon, Trash2Icon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Check, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { timeText } from "../core/zone";
import { type Comment, type Thread, initialOf, placeOf, shownThreads, stateWords } from "./comments";
import { KIND_LABEL, type Panel, stackOf } from "./model";
import { panelTitle } from "./PanelExtras";
import type { Past } from "./revisions";
import { canSave } from "./sharing";
import * as st from "./state";
import * as talk from "./talk-state";

const nameOf = (p: Panel): string => panelTitle(p) || KIND_LABEL[p.kind];
const when = (at: number | null): string => (at === null ? "" : timeText(at));

// ---- 開くボタン --------------------------------------------------------------------------------------

/** 狭い画面では絵だけにして、ダッシュボードの題の幅を残す。 */
const LABEL = "max-[1359px]:hidden";

/** 上の欄の「コメント 2」「履歴」（表がなければ出さない）。 */
export function TalkButtons() {
  const shown = talk.shownPane.value;
  const n = [...talk.counts.value.values()].reduce((a, b) => a + b, 0);
  return (
    <>
      {talk.talking.value ? (
        <Button id="dashComments" variant="outline" size="sm" aria-label={n ? `コメント ${n}` : "コメント"} aria-pressed={shown === "comments"} className={cn(shown === "comments" && "bg-accent")} title={n ? `未対応のコメント ${n} 件` : "コメント"}
          onClick={() => talk.openPane(shown === "comments" ? "" : "comments")}><MessageCircleIcon /><span className={LABEL}>コメント</span>{n ? <span className="font-semibold tabular-nums">{n}</span> : null}</Button>
      ) : null}
      {talk.tracking.value ? (
        <Button id="dashHistory" variant="outline" size="sm" aria-label="履歴" aria-pressed={shown === "history"} className={cn(shown === "history" && "bg-accent")} title="変更履歴（保存するたびの版）"
          onClick={() => talk.openPane(shown === "history" ? "" : "history")}><HistoryIcon /><span className={LABEL}>履歴</span></Button>
      ) : null}
    </>
  );
}

/** パネルの題の行の印（未対応のコメントがあるとき）。 */
export function PanelTalk({ p }: { p: Panel }) {
  const n = talk.talking.value ? talk.counts.value.get(p.id) ?? 0 : 0;
  if (!n) return null;
  return (
    <Button variant="outline" size="xs" data-screen-only className="panelTalk h-5 shrink-0 gap-1 border-primary/50 px-1.5 text-[11px] text-primary" aria-label={`「${nameOf(p)}」のコメント ${n} 件`}
      title={`未対応のコメント ${n} 件`} onPointerDown={(e) => e.stopPropagation()} onClick={() => talk.openPane("comments", p.id)}><MessageCircleIcon className="size-3" />{n}</Button>
  );
}

/** パネルのメニューの「コメント…」。 */
export const PanelTalkItem = ({ p }: { p: Panel }) =>
  (talk.talking.value ? <DropdownMenuItem onSelect={() => talk.openPane("comments", p.id)}>コメント…</DropdownMenuItem> : null);

// ---- コメント ----------------------------------------------------------------------------------------

/** 付いているパネルを見えるところへ（重ねたパネルはタブも切り替える）。 */
export function goTo(id: string): void {
  const panels = st.layout.peek().panels;
  const p = panels.find((x) => x.id === id);
  if (!p) return;
  const host = p.stack || p.id;
  if (stackOf(panels, panels.find((x) => x.id === host) ?? p).length > 1) st.activeTab.value = { ...st.activeTab.peek(), [host]: id };
  const box = document.querySelector<HTMLElement>(`.dashBoard [data-panel="${CSS.escape(host)}"]`);
  box?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  box?.animate([{ boxShadow: "0 0 0 3px var(--primary)" }, { boxShadow: "0 0 0 3px transparent" }], { duration: 1400 });
}

/** 書く欄（Ctrl+Enter でも書ける）。 */
function Write({ label, button, onWrite, onCancel, focus, children }: { label: string; button: string; onWrite: (text: string) => Promise<boolean>; onCancel?: () => void; focus: boolean; children?: React.ReactNode }) {
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (focus) area.current?.focus(); }, [focus, label]);
  const busy = talk.busy.value;
  const go = async () => { if (text.trim() && await onWrite(text.trim())) setText(""); };
  const key = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); } };
  return (
    <div className="flex flex-col gap-1.5">
      <Textarea ref={area} rows={2} maxLength={2000} value={text} aria-label={label} placeholder={label} className="min-h-14 bg-background" onChange={(e) => setText(e.target.value)} onKeyDown={key} />
      {children}
      <div className="flex justify-end gap-1.5">
        {onCancel ? <Button variant="ghost" size="xs" onClick={onCancel}>取消</Button> : null}
        <Button size="xs" disabled={busy || !text.trim()} title="Ctrl+Enter でも送信可能" onClick={() => void go()}>{busy ? <><Spinner className="size-3" />送信中…</> : button}</Button>
      </div>
    </div>
  );
}

function CommentRow({ c, t }: { c: Comment; t: Thread }) {
  const words = stateWords(c.state);
  // ほかの人の返信がある最初のコメントは、書いた本人でも消せない（作成者は消せる）
  const held = c === t.first && !st.item.value?.mine && t.replies.some((r) => !r.mine);
  return (
    <div className="commentRow group/comment flex gap-2" data-comment={c.id}>
      <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{initialOf(c.author)}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-h-6 items-center gap-1.5 text-xs">
          <span className="min-w-0 overflow-hidden text-sm font-semibold text-ellipsis whitespace-nowrap">{c.author}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">{when(c.at)}</span>
          {c.canDelete && !held ? (
            <Button variant="ghost" size="icon-xs" className="ml-auto text-muted-foreground" aria-label={`${c.author} のコメントを削除`} title="削除" disabled={talk.busy.value} onClick={() => void talk.remove(t, c)}><Trash2Icon /></Button>
          ) : null}
        </div>
        <p className="commentBody text-sm break-words whitespace-pre-wrap">{c.body}</p>
        {c.state && words ? (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="commentState rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">投稿時: {words}</span>
            <Button variant="outline" size="xs" title="期間・共通の条件・選択を、投稿時と同じ内容に設定" onClick={() => talk.showAsWritten(c)}>この表示を再現</Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ThreadCard({ t }: { t: Thread }) {
  const [replying, setReplying] = useState(false);
  const { first, replies } = t;
  const at = placeOf(first, st.layout.value.panels, nameOf);
  const done = first.doneAt !== null;
  // 最初のコメントが消えた返信だけのもの: 返信・対応済みは付けられない
  const lost = Boolean(first.parent);
  return (
    <li className={cn("commentThread flex flex-col gap-2.5 rounded-lg border bg-card p-3", done && "opacity-75")} data-done={done || undefined}>
      <div className="flex items-center gap-2 text-xs">
        {first.panel && !at.gone
          ? <button type="button" className="min-w-0 overflow-hidden text-left text-ellipsis whitespace-nowrap text-primary hover:underline" title="このパネルを表示" onClick={() => goTo(first.panel)}>{at.title}</button>
          : <span className={cn("min-w-0 overflow-hidden text-ellipsis whitespace-nowrap", at.gone ? "text-muted-foreground" : "text-primary")}>{at.title}{at.gone ? "（削除済みのパネル）" : ""}</span>}
        {done ? <span className="ml-auto shrink-0 text-muted-foreground" title={`${first.doneBy} ${when(first.doneAt)}`}>対応済み（{first.doneBy}）</span> : null}
      </div>
      <CommentRow c={first} t={t} />
      {replies.map((c) => <CommentRow key={c.id} c={c} t={t} />)}
      {lost ? null : replying ? (
        <Write label="返信" button="返信" focus onCancel={() => setReplying(false)}
          onWrite={async (text) => { const ok = await talk.add(text, { parent: first.id }, false); if (ok) setReplying(false); return ok; }} />
      ) : (
        <div className="flex gap-1.5">
          <Button variant="outline" size="xs" onClick={() => setReplying(true)}>返信</Button>
          <Button variant="outline" size="xs" disabled={talk.busy.value} onClick={() => void talk.resolve(first, !done)}>{done ? "未対応に戻す" : "対応済みにする"}</Button>
        </div>
      )}
    </li>
  );
}

function Comments() {
  const place = talk.place.value;
  const panels = st.layout.value.panels;
  // 付けるところ（パネルのメニュー・印から開いたら、そのパネル）
  const [to, setTo] = useState(place ?? "");
  useEffect(() => setTo(place ?? ""), [place]);
  const target = panels.find((p) => p.id === to) ?? null;
  const [withView, setWithView] = useState(true);
  const now = stateWords(talk.viewNow() ?? null);
  const all = talk.comments.value;
  const list = shownThreads(talk.threads.value, place, talk.showDone.value);
  const hidden = talk.showDone.value ? 0 : shownThreads(talk.threads.value, place, true).length - list.length;
  const error = talk.commentsError.value;
  return (
    <>
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-semibold">コメント</h3>
        <Check className="text-xs" checked={talk.showDone.value} onChange={(v) => { talk.showDone.value = v; }}>対応済みも表示</Check>
        <Button variant="ghost" size="icon-xs" aria-label="コメントの欄を閉じる" onClick={() => talk.openPane("")}><XIcon /></Button>
      </div>
      {place ? (
        <div className="flex items-center gap-2 rounded-md bg-muted px-2 py-1 text-xs">
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">「{placeOf({ panel: place, panelTitle: "" }, panels, nameOf).title}」のコメントのみ</span>
          <Button variant="ghost" size="xs" className="h-5" onClick={() => { talk.place.value = null; }}>すべて表示</Button>
        </div>
      ) : null}
      <Write label={`${target ? `「${nameOf(target)}」` : "画面全体"}にコメント`} button="送信" focus={Boolean(place)}
        onWrite={(text) => talk.add(text, { panel: target, title: target ? nameOf(target) : "" }, withView)}>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          コメントの対象
          <NativeSelect size="sm" className="min-w-0 flex-1" value={target ? to : ""} aria-label="コメントの対象" onChange={(e) => setTo(e.target.value)}>
            <NativeSelectOption value="">画面全体</NativeSelectOption>
            {panels.map((p) => <NativeSelectOption key={p.id} value={p.id}>{nameOf(p)}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        {now ? <Check className="text-xs" checked={withView} onChange={setWithView} title="閲覧者が「この表示を再現」を押すと、同じ期間・条件・選択を設定可能">現在の表示も記録（{now}）</Check> : null}
      </Write>
      {error ? <Notice tone="warn">コメントの取得に失敗: {error}</Notice> : null}
      {all === null ? (error ? null : <Spinner className="mx-auto" />) : list.length ? (
        <ul className="flex flex-col gap-2.5">{list.map((t) => <ThreadCard key={t.first.id} t={t} />)}</ul>
      ) : <Note className="py-2 text-center">{hidden ? "未対応のコメントなし" : "コメントなし"}</Note>}
      {hidden ? <Note className="text-center">対応済み {hidden} 件</Note> : null}
    </>
  );
}

// ---- 変更履歴 ----------------------------------------------------------------------------------------

/** 前の版にできること（見る・戻す・複製）。 */
function VersionButtons({ v, seeing }: { v: Past; seeing: boolean }) {
  const writing = Boolean(st.writing.value) || st.opening.value;
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button variant="outline" size="xs" disabled={writing} onClick={() => void st.viewVersion(seeing ? null : v)}>{seeing ? "現在の版に戻る" : "この版を表示"}</Button>
      {st.item.value && canSave(st.item.value) ? <Button variant="outline" size="xs" disabled={writing} title="この版の内容を新しい版として保存（現在の版は履歴に残る）" onClick={() => void st.restoreVersion(v)}>この版に戻す</Button> : null}
      <Button variant="outline" size="xs" disabled={writing} title="この版を、自分の新しいダッシュボードとして保存" onClick={() => void st.duplicate(v)}>複製</Button>
    </div>
  );
}

function VersionRow({ v, current, last }: { v: Past; current: boolean; last: boolean }) {
  const seeing = st.viewing.value?.revision === v.revision;
  return (
    <li className="versionRow relative flex gap-3 pb-4" data-revision={v.revision} data-seeing={seeing || undefined}>
      {last ? null : <span aria-hidden className="absolute top-3 bottom-0 left-[5px] w-0.5 bg-border" />}
      <span aria-hidden className={cn("relative mt-1 size-3 shrink-0 rounded-full border-2", current ? "border-primary bg-primary" : seeing ? "border-primary bg-background" : "border-muted-foreground/50 bg-background")} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2 text-xs">
          <span className="text-sm font-semibold">版 {v.revision}</span>
          <span className="text-muted-foreground tabular-nums">{when(v.at)}</span>
          <span className="text-muted-foreground">{v.user}</span>
          {seeing ? <span className="font-medium text-primary">表示中</span> : null}
        </div>
        {v.approved ? <span className="versionApproved text-xs text-muted-foreground">承認: {v.approved}</span> : null}
        <ul className="versionChanges flex flex-col text-sm break-words">
          {(v.changes || "変更点の記録なし").split("\n").map((x, i) => <li key={i}>{x}</li>)}
        </ul>
        {current ? <Note>現在の版</Note> : <VersionButtons v={v} seeing={seeing} />}
      </div>
    </li>
  );
}

function History() {
  const list = talk.history.value;
  const error = talk.historyError.value;
  const now = st.item.value?.revision ?? 0;
  return (
    <>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">変更履歴</h3>
        <Button variant="ghost" size="icon-xs" aria-label="変更履歴の欄を閉じる" onClick={() => talk.openPane("")}><XIcon /></Button>
      </div>
      {error ? <Notice tone="warn">変更履歴の取得に失敗: {error}</Notice> : null}
      {list === null ? (error ? null : <Spinner className="mx-auto" />) : list.length ? (
        <ol>{list.map((v, i) => <VersionRow key={v.revision} v={v} current={now ? v.revision === now : i === 0} last={i === list.length - 1} />)}</ol>
      ) : <Note className="py-2 text-center">履歴なし（次の保存から記録）</Note>}
      <Note className="mt-auto">保存するたびに 1 版を記録。保持するのは新しい 25 版まで</Note>
    </>
  );
}

// ---- 欄と帯 ------------------------------------------------------------------------------------------

/** 右の欄（コメントか変更履歴。1 度に 1 つ）。 */
export function TalkPane() {
  const which = talk.shownPane.value;
  if (which !== "comments" && which !== "history") return null;
  return (
    <aside aria-label={which === "comments" ? "コメント" : "変更履歴"} data-screen-only className="talkPane flex w-80 shrink-0 flex-col gap-3 overflow-auto border-l bg-background p-4">
      {which === "comments" ? <Comments /> : <History />}
    </aside>
  );
}

/** 前の版を見ている間の帯。 */
export function VersionBar() {
  const v = st.viewing.value;
  if (!v) return null;
  return (
    <div className="versionBar flex flex-wrap items-center gap-2 border-b border-primary/30 bg-primary/10 px-4 py-1.5 text-sm" role="status">
      <HistoryIcon className="size-4 text-primary" />
      <span>版 {v.revision}（{when(v.at)} {v.user}）を表示中。閲覧のみ</span>
      {v.title && v.title !== st.item.value?.title ? <span className="text-muted-foreground">題名「{v.title}」</span> : null}
      <VersionButtons v={v} seeing />
    </div>
  );
}
