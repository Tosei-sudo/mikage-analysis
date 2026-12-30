// 右の記事: 種類・分類、題名、手入れの帯、本文。承認を待つ版は、違いを見て承認・差し戻し。
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ArchiveIcon, ArchiveRestoreIcon, BookOpenIcon, CheckIcon, EllipsisIcon, LinkIcon, PencilIcon, UndoIcon, UserCogIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Picker } from "@/components/pick";
import { Notice } from "@/components/app";
import { LevelMark } from "../app/LevelBand";
import { status } from "../core/esri";
import { dayText, timeText } from "../core/zone";
import { copyText } from "../export/save";
import type { Article, Revision, Whole } from "./api";
import { Body } from "./Blocks";
import { Diff } from "./Diff";
import { levelOf } from "./levels";
import * as m from "./model";
import { Band, KindBadge, LinkChip } from "./parts";
import * as st from "./state";
import { DiffOrAll, VersionMenu } from "./Versions";
import { startEdit } from "./writing";

export function Reader() {
  const id = st.opened.value;
  const w = st.whole.value;
  const error = st.wholeError.value;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo(0, 0); }, [id]);
  return (
    <article ref={box} aria-label={w?.article?.title ?? "記事"} className="@container min-w-0 flex-1 overflow-y-auto bg-background px-6 py-4">
      {!id ? <div className="grid h-full place-items-center text-sm text-muted-foreground"><span className="flex flex-col items-center gap-2"><BookOpenIcon className="size-8 opacity-40" />一覧から記事を選択</span></div>
        : error ? <div className="flex max-w-lg flex-col items-start gap-3"><Notice tone="bad" quiet>{error}</Notice><Button variant="outline" size="sm" onClick={() => void st.reload()}>もう一度</Button></div>
          : w ? <Page key={id} w={w} /> : <Spinner className="m-6" />}
    </article>
  );
}

function Page({ w }: { w: Whole }) {
  const rev = st.versionOf(w, st.looking.value);
  const now: Article | Revision | null = rev ?? w.article;
  const figures = useMemo(() => new Map(w.figures.map((f) => [f.id, f])), [w.figures]);
  const [show, setShow] = useState<"diff" | "all">("diff");
  if (!now) return null;
  const diff = rev && w.article && show === "diff";
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-3">
      <Bands w={w} rev={rev} />
      <Head w={w} now={now} rev={rev} />
      {rev && w.article ? <DiffOrAll value={show} onChange={setShow} /> : null}
      {diff ? <Diff before={w.article!} after={rev} /> : <Body text={now.body ?? ""} summary={now.summary} specs={rev && w.article ? [] : w.specs} around={{ figures, onArticle: (id) => void st.openArticle(id) }} />}
    </div>
  );
}

function Head({ w, now, rev }: { w: Whole; now: Article | Revision; rev?: Revision }) {
  const a = w.article;
  return (
    <header className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-2 @max-2xl:flex-col-reverse">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <KindBadge kind={now.kind} />
          <LevelMark level={levelOf(now)} />
          {now.links.map((x) => <LinkChip key={x.kind + x.id} link={x} onClick={() => st.choose({ at: x.kind === "MEMBER" ? x.of ?? "" : x.name, kind: "" })} />)}
        </div>
        {rev ? null : <Tools w={w} />}
      </div>
      <h1 className="text-2xl leading-tight font-bold break-words">{now.title || "（題名なし）"}</h1>
      {rev || !a ? <p className="text-xs text-muted-foreground">{rev ? `${m.STATE_WORD[rev.state]}・${st.nameOf(rev.by)}${rev.at === null ? "" : `・${timeText(rev.at)}`}` : ""}</p> : <Line a={a} />}
    </header>
  );
}
function Line({ a }: { a: Article }) {
  const due = m.isDue(a, st.shelf.value.now);
  const parts: ReactNode[] = [
    `更新 ${a.at === null ? "" : dayText(a.at)} ${st.nameOf(a.by)}`,
    a.checkedAt !== null && a.checkedAt > (a.at ?? 0) ? `確認 ${dayText(a.checkedAt)} ${st.nameOf(a.checkedBy)}` : "",
    a.reviewAt === null ? "" : <span key="r" className={due ? "font-semibold text-warning" : undefined}>見直し {m.monthText(a.reviewAt)}</span>,
    a.manager ? `管理人 ${st.nameOf(a.manager)}` : "",
    a.id,
  ].filter(Boolean);
  return <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">{parts.map((x, i) => <span key={i}>{i ? "・ " : ""}{x}</span>)}</p>;
}

/** 編集・版・操作。 */
function Tools({ w }: { w: Whole }) {
  const a = w.article;
  const [managing, setManaging] = useState(false);
  if (!a) return null;
  const busy = st.busy.value;
  const cite = `${a.title}（${a.id}）`;
  const copy = (text: string, what: string) => void copyText(text, { what: "web-text", used: null }).then(() => status(`${what}をコピー`));
  const put = async () => {
    if (await st.sure("記事をしまう", "一覧・検索・記録フォームに出なくなる。リンクからは開き、いつでも戻せる", "しまう")) await st.archive(a.id, true);
  };
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {a.archived || w.mine ? null : <Button variant="outline" size="sm" onClick={() => void startEdit(w)}><PencilIcon />編集</Button>}
      <VersionMenu w={w} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="icon-sm" aria-label="記事の操作" disabled={busy}><EllipsisIcon /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => copy(`${location.origin}/${st.addressOf(a.id)}`, "リンク")}><LinkIcon />リンクをコピー</DropdownMenuItem>
          <DropdownMenuItem title={cite} onSelect={() => copy(cite, "引用")}><LinkIcon />引用（題名と ID）をコピー</DropdownMenuItem>
          {w.can.check && !a.archived ? <DropdownMenuItem title="今のままで正しいことを記録（見直しの時期は、ここから数え直す）" onSelect={() => void st.check(a.id)}><CheckIcon />確かめた</DropdownMenuItem> : null}
          {w.can.manager ? <DropdownMenuItem onSelect={() => setManaging(true)}><UserCogIcon />管理人を変更…</DropdownMenuItem> : null}
          {w.can.archive ? <DropdownMenuItem onSelect={() => void (a.archived ? st.archive(a.id, false) : put())}>{a.archived ? <><ArchiveRestoreIcon />一覧に戻す</> : <><ArchiveIcon />しまう…</>}</DropdownMenuItem> : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {managing ? <ManagerDialog a={a} onClose={() => setManaging(false)} /> : null}
    </div>
  );
}
function ManagerDialog({ a, onClose }: { a: Article; onClose: () => void }) {
  const [user, setUser] = useState(a.manager);
  const people = st.home.value?.people ?? [];
  const known = people.find((p) => m.sameUser(p.user, user))?.user ?? user;
  const choices = [{ value: "", label: "担当「管理者」の人だけ" }, ...people.map((p) => ({ value: p.user, label: p.name, words: p.user }))];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>管理人を変更</DialogTitle>
          <DialogDescription>管理人は、この記事の承認・見直し・しまう操作が可能。担当「管理者」の人は、いつでも可能</DialogDescription>
        </DialogHeader>
        <Picker label="管理人" search className="w-full" choices={choices} value={[known]} none={known || "担当「管理者」の人だけ"} onChange={([v]) => setUser(v)} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>キャンセル</Button>
          <Button disabled={m.sameUser(known, a.manager) || known === a.manager || st.busy.value} onClick={() => void st.setManager(a.id, known).then((ok) => { if (ok) onClose(); })}>変更</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- 帯 ----------------------------------------------------------------------------------------------------

function Bands({ w, rev }: { w: Whole; rev?: Revision }) {
  const a = w.article;
  const now = st.shelf.value.now;
  const look = (id: string) => { st.looking.value = id; };
  return (
    <>
      {rev && w.article ? <Button variant="ghost" size="sm" className="self-start" onClick={() => look("")}><UndoIcon />公開中の記事（版 {w.article.revision}）を表示</Button> : null}
      {w.can.decide ? w.waiting.map((r) => (r.id === rev?.id ? <Decide key={r.id} rev={r} />
        : <Band key={r.id} label="承認待ち" tone="warn" actions={<Button size="sm" onClick={() => look(r.id)}>内容を確認</Button>}>{st.nameOf(r.by)} の版が承認待ち{r.note ? `: ${r.note}` : ""}</Band>)) : null}
      {w.mine ? <Mine w={w} mine={w.mine} rev={rev} /> : null}
      {a?.archived ? <Band label="しまった記事" actions={w.can.archive ? <Button variant="outline" size="sm" disabled={st.busy.value} onClick={() => void st.archive(a.id, false)}>一覧に戻す</Button> : null}>しまった記事（一覧・検索・記録フォームには出ない）</Band> : null}
      {a && !rev && m.isDue(a, now) ? (
        <Band label="見直しの時期" tone="warn" actions={w.can.check ? <Button variant="outline" size="sm" disabled={st.busy.value} title="今のままで正しいことを記録" onClick={() => void st.check(a.id)}><CheckIcon />確かめた</Button> : null}>
          見直しの時期（{dayText(a.reviewAt!)}）を過ぎた記事。{w.can.check ? "中身が今も正しければ「確かめた」、違っていれば編集" : "管理人の確認待ち"}
        </Band>
      ) : null}
    </>
  );
}

/** 自分の下書き・差し戻し・承認待ち。 */
function Mine({ w, mine, rev }: { w: Whole; mine: Revision; rev?: Revision }) {
  const id = mine.article;
  const at = mine.at === null ? "" : `（${timeText(mine.at)}）`;
  const busy = st.busy.value;
  const drop = async () => { if (await st.sure("下書きを破棄", "書きかけの中身は戻せない", "破棄", true)) await st.discard(id); };
  const see = w.article && rev?.id !== mine.id ? <Button variant="ghost" size="sm" onClick={() => { st.looking.value = mine.id; }}>違いを見る</Button> : null;
  if (mine.state === "WAITING") {
    return <Band label="自分の版" actions={<>{see}<Button variant="outline" size="sm" disabled={busy} title="下書きに戻して、続きを書く" onClick={() => void st.withdraw(id)}>取り下げ</Button></>}>自分の版が承認待ち{at}。管理人が承認すると公開</Band>;
  }
  const back = mine.state === "RETURNED";
  return (
    <Band label="自分の版" tone={back ? "warn" : "info"} actions={<>{see}<Button size="sm" disabled={w.article?.archived} onClick={() => void startEdit(w)}><PencilIcon />{back ? "直して再提出" : "続きを書く"}</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => void drop()}>破棄</Button></>}>
      {back ? `${st.nameOf(mine.decidedBy)} が差し戻し${mine.decidedAt === null ? "" : `（${timeText(mine.decidedAt)}）`}。理由: ${mine.decidedNote}` : `自分の下書きあり${at}。本人だけに表示`}
    </Band>
  );
}

/** 承認して公開・差し戻し（理由が要る）。 */
function Decide({ rev }: { rev: Revision }) {
  const [why, setWhy] = useState<string | null>(null);
  const busy = st.busy.value;
  return (
    <section aria-label="承認" className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="min-w-48 flex-1"><b className="font-semibold">{st.nameOf(rev.by)} の版が承認待ち</b>{rev.at === null ? "" : `（${timeText(rev.at)}）`}{rev.note ? <div className="break-words">変更のひとこと: {rev.note}</div> : null}</div>
        {why === null ? <><Button variant="outline" size="sm" disabled={busy} onClick={() => setWhy("")}>差し戻し…</Button><Button size="sm" disabled={busy} onClick={() => void st.decide(rev, "approve", "")}><CheckIcon />承認して公開</Button></> : null}
      </div>
      {why === null ? null : (
        <div className="flex flex-col gap-1.5">
          <Textarea autoFocus aria-label="差し戻しの理由" placeholder="直してほしい所（書いた人に表示）" maxLength={900} rows={2} value={why} onChange={(e) => setWhy(e.target.value)} className="min-h-0 bg-background" />
          <div className="flex justify-end gap-1.5"><Button variant="ghost" size="sm" onClick={() => setWhy(null)}>キャンセル</Button><Button variant="destructive" size="sm" disabled={busy || !why.trim()} onClick={() => void st.decide(rev, "return", why.trim())}>差し戻す</Button></div>
        </div>
      )}
    </section>
  );
}
