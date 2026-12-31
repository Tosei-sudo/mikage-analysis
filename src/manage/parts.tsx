// 「データ管理」の画面で使う小さな部品: 件数の並び、状態の札、手で直すものの行と一覧の窓、元に戻す前に確かめる窓。
import { useEffect, type ReactNode } from "react";
import { ExternalLinkIcon, RefreshCwIcon, Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice, Problem } from "@/components/app";
import { tint } from "@/lib/tint";
import { cn } from "@/lib/utils";
import type { Change, Count, Detail, Special } from "./api";
import { shortDay } from "../tickets/model";
import * as m from "./model";
import * as st from "./state";
import type { Use } from "./uses";

/** 最後の記録の日（「12/30」）。 */
export const lastDay = (ms: number | null): string => (ms === null ? "" : shortDay(ms, Date.now()));

/** 右の欄の 1 まとまり。 */
export function Part({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("flex flex-col gap-2", className)}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** 1 行の事実（<dl> の中）。 */
export function Fact({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b py-1.5 text-sm" title={title}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold tabular-nums">{children}</dd>
    </div>
  );
}
/** 書き換えるもの（書き換えたもの）の件数。0 件の表は出さない。to: 付け直す先の名前。 */
export function Facts({ counts, more, label, to = "" }: { counts: readonly Count[]; more: Special; label: string; to?: string }) {
  const [records, ...rest] = counts.filter((c) => c.rows > 0);
  const one = (c: Count) => <Fact key={c.key} label={c.label} title={c.writable ? undefined : c.why}>{m.count(c.rows)} 件{c.writable ? "" : <span className="ml-1.5 text-xs font-normal text-warning">書き換え不可</span>}</Fact>;
  const [below, own, things] = [m.movedWord(more.below), m.movedWord(more.individuals), more.things?.joined ?? 0];
  const classes = more.classes ?? [];
  const again = more.relabel;
  if (!records && !below && !own && !things && !classes.length && !again) return <Note>書き換えるデータなし（分類体系だけを変更）</Note>;
  const locked = counts.filter((c) => c.rows > 0 && !c.writable);
  return (
    <>
      <dl aria-label={label} className="grid grid-cols-1 gap-x-8 @lg:grid-cols-2">
        {again ? <Fact label="対象物">{m.count(again.things)} 個</Fact> : null}
        {records ? one(records) : null}
        {again?.moved ? <Fact label="個体の登録">{m.count(again.moved)} 個を「{to}」へ移動</Fact> : null}
        {again?.made ? <Fact label="新しい分類">「{to}」を作成</Fact> : null}
        {below ? <Fact label="下の分類">{below}</Fact> : null}
        {own ? <Fact label="個体">{own}</Fact> : null}
        {things ? <Fact label="対象物" title="統合する個体の対象物を、残す個体の対象物に合わせる">{m.count(things)} を合わせる</Fact> : null}
        {classes.length ? <Fact label="分類の活動" title={classes.map(m.shown).join("\n")}>{m.count(classes.length)} つの分類</Fact> : null}
        {rest.map(one)}
      </dl>
      {more.settings?.length ? <Note>設定ファイルの activities にもある言葉: {more.settings.join("、")}。設定ファイルは書き換えず、画面では残す活動に置き換えて表示</Note> : null}
      {more.things?.mixed.length ? <Note>変えない対象物（別の個体の記録がまざる）: {more.things.mixed.join("、")}</Note> : null}
      {locked.length ? <Note>書き換え不可の表: {[...new Set(locked.map((c) => c.why).filter(Boolean))].join("、") || "編集できない表"}。書いてある前の名前は、今の名前として読む</Note> : null}
    </>
  );
}

const LOOK: Record<string, string> = { DONE: "--success", RUNNING: "--warning", UNDOING: "--warning" };
export function StateBadge({ c }: { c: Change }) {
  return <span className="manageState inline-block rounded px-2 py-0.5 text-xs/4 font-semibold whitespace-nowrap" style={tint(LOOK[c.state] ?? "")}>{m.stateWord(c)}</span>;
}

/** 前 → 後。 */
export function Turned({ c, className }: { c: Pick<Change, "kind" | "before" | "after">; className?: string }) {
  const w = m.wordsOfChange(c);
  return <span className={cn("break-words", className)} title={`${c.before.map(m.shown).join("・")} → ${m.shown(c.after)}`}><b className="font-semibold">{w.before}</b> → {w.after}</span>;
}

/** 進み具合の棒。 */
export function Meter({ c }: { c: Change }) {
  const { part, text } = m.progressOf(c);
  return (
    <div className="flex flex-col gap-1.5">
      <div role="progressbar" aria-label="進み具合" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)} aria-valuetext={text} className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${part * 100}%` }} />
      </div>
      <span className="text-sm text-muted-foreground tabular-nums">{text}</span>
    </div>
  );
}

/** 実行中・途中で止まった変更（統合の欄のほかの画面で、上に出す）。wait: 終わるまで何ができないか。 */
export function Halfway({ h, wait }: { h: Change; wait: string }) {
  return (
    <section aria-label="実行中の変更" className="flex flex-col gap-2 rounded-md border bg-accent/40 px-4 py-3">
      <h3 className="text-sm font-semibold">{h.running ? `${m.kindWord(h)}を実行中` : "途中で止まった変更あり"}</h3>
      <p className="text-sm"><Turned c={h} /></p>
      <Meter c={h} />
      {h.running ? null : (
        <>
          <Note>{h.problem ? `止まった理由: ${h.problem}。` : ""}{wait}</Note>
          <div className="flex flex-wrap gap-2">
            {h.can.resume ? <Button size="sm" disabled={st.busy.value} onClick={() => void st.resume(h.id)}>続きから</Button> : null}
            {h.can.undo ? <Button variant="outline" size="sm" disabled={st.busy.value} onClick={() => { st.undoing.value = h; }}><Undo2Icon />元に戻す…</Button> : null}
          </div>
        </>
      )}
    </section>
  );
}

// ---- 手で直すもの ----------------------------------------------------------------------------------------------

/** 名前が出てくるダッシュボードと共通の指標の、行と一覧の窓。fix: 統合（前の名前がなくなるので、手で直す）。付け直しは分類が残るので、確かめるだけ。 */
export function ByHand({ uses, names, fix = true }: { uses: Use[] | null; names: readonly string[]; fix?: boolean }) {
  useEffect(st.readBooks, []);
  const open = st.usesOpen.value;
  const error = st.booksError.value;
  if (error) return <Problem>ダッシュボードの確認に失敗: {error}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={st.rereadBooks}>もう一度</Button></Problem>;
  if (!uses) return <Note className="flex items-center gap-1.5"><Spinner className="size-3.5" />名前が出てくるダッシュボードを確認中</Note>;
  const said = `${names.slice(0, 4).map((x) => `「${x}」`).join("")}${names.length > 4 ? `ほか ${names.length - 4} つ` : ""}`;
  const title = `${fix ? "手で直すもの" : "ダッシュボード"} ${uses.length} 件`;
  return (
    <>
      {uses.length ? (
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
          <b className="font-semibold text-warning">{title}</b>
          <span className="text-muted-foreground">{said}が{fix ? "出てくるダッシュボード" : "SQL・設定に出てくるダッシュボード"}{uses.some((u) => u.shared) ? "と共通の指標" : ""}</span>
          <Button variant="link" size="sm" className="h-auto p-0" onClick={() => { st.usesOpen.value = true; }}>一覧を見る</Button>
        </p>
      ) : <Note>{said}が出てくるダッシュボードなし</Note>}
      <Dialog open={open} onOpenChange={(v) => { st.usesOpen.value = v; }}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>SQL・式・設定に{said}が出てくるもの。{fix ? "統合では書き換わらないので、統合のあとに編集" : "付け直した記録が、この名前では当たらなくなることがある。直すかは、開いて確かめる"}</DialogDescription>
          </DialogHeader>
          <ul className="min-h-0 overflow-y-auto border-y" aria-label={title}>
            {uses.map((u) => <UseRow key={u.board?.id ?? u.shared!.id} u={u} />)}
            {uses.length ? null : <li className="py-3 text-sm text-muted-foreground">残りなし</li>}
          </ul>
          <DialogFooter className="sm:justify-between">
            <Button variant="outline" onClick={st.rereadBooks}><RefreshCwIcon />もう一度確かめる</Button>
            <Button onClick={() => { st.usesOpen.value = false; }}>閉じる</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
function UseRow({ u }: { u: Use }) {
  const title = u.board ? u.board.title : u.shared!.name;
  const owner = u.board ? st.nameOf(u.board.owner) : "";
  return (
    <li className="flex flex-col gap-0.5 border-b py-2 text-sm last:border-b-0">
      <span className="flex flex-wrap items-baseline gap-x-2">
        {u.board?.hidden ? <span className="font-semibold">自分だけのダッシュボード</span>
          : u.board ? <a className="inline-flex items-center gap-1 font-semibold text-primary hover:underline" href={`#dashboard/${encodeURIComponent(u.board.id)}`} target="_blank" rel="noreferrer">{title}<ExternalLinkIcon className="size-3.5" /></a>
            : <span className="font-semibold">共通の指標「{title}」</span>}
        {owner ? <span className="text-xs text-muted-foreground">作成者 {owner}</span> : null}
      </span>
      <span className="text-xs text-muted-foreground">{u.names.map((x) => `「${x}」`).join("")}{u.board?.hidden ? `が ${u.places.length} か所` : `: ${u.places.join("、")}`}</span>
    </li>
  );
}

// ---- 終わった変更の中身 -------------------------------------------------------------------------------------------

/** 書き換えた件数・書き換えられなかったもの・残した分類・元に戻さなかったもの・手で直すもの。 */
export function Outcome({ d }: { d: Detail }) {
  const uses = st.usesAfter(d);
  const again = st.isRelabel(d);
  const skipped = (st.isFix(d) || again) && d.state === "DONE";
  const what = again ? "付け直し" : st.isFix(d) ? "直し" : "統合";
  return (
    <>
      {d.failed.length ? <Notice tone="warn">書き換えられなかった表:{d.failed.map((f) => `\n${f.label}: ${f.why}`)}</Notice> : null}
      {d.stay.length ? <Notice tone="warn">残した分類: {d.stay.map(m.shown).join("、")}（{again ? "ほかの記録などが使っているため" : "統合の途中で、下に分類か個体が足されたため"}）</Notice> : null}
      {st.isMerge(d) || again ? <Part title="書き換えたもの"><Facts counts={d.counts} more={d} label="書き換えたもの" to={m.leafOf(d.after)} /></Part> : null}
      {d.fix ? <Fixed fix={d.fix} /> : null}
      {d.leftCount ? (
        <Part title={`${!skipped ? "元に戻さなかったもの" : again ? "付け直さなかったもの" : "直さなかったもの"} ${m.count(d.leftCount)} 件`}>
          <Note>{skipped ? (again ? "「付け直す」を押した" : "点検の") : what === "直し" ? "直した" : `${what}の`}あとに人が変えたため、そのまま</Note>
          <ul className="max-h-60 overflow-y-auto rounded-md border text-sm">
            {d.left.map((x) => <li key={`${x.table} ${x.id}`} className="flex gap-3 border-b px-3 py-1.5 last:border-b-0"><span className="shrink-0 text-muted-foreground">{x.table}</span><span className="min-w-0 break-words">{x.what || x.id}</span></li>)}
            {d.leftCount > d.left.length ? <li className="px-3 py-1.5 text-muted-foreground">ほか {m.count(d.leftCount - d.left.length)} 件</li> : null}
          </ul>
        </Part>
      ) : null}
      {st.isMerge(d) && d.state === "DONE" ? <ByHand uses={uses} names={m.goneNames(d, st.tree.value.roots.map((r) => r.name))} /> : null}
    </>
  );
}

/** 点検で直した行（元に戻したものは、戻した行）。 */
function Fixed({ fix }: { fix: NonNullable<Detail["fix"]> }) {
  return (
    <Part title={`対象の行 ${m.count(fix.count)}`}>
      <ul className="max-h-60 overflow-y-auto rounded-md border text-sm">
        {fix.lines.map((x, n) => <li key={`${n} ${x}`} className="border-b px-3 py-1.5 break-words last:border-b-0">{m.shown(x)}</li>)}
        {fix.count > fix.lines.length ? <li className="px-3 py-1.5 text-muted-foreground">ほか {m.count(fix.count - fix.lines.length)} 行</li> : null}
      </ul>
    </Part>
  );
}

// ---- 元に戻す --------------------------------------------------------------------------------------------------

export function UndoDialog() {
  const c = st.undoing.value;
  if (!c) return null;
  const close = () => { st.undoing.value = null; };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{m.kindWord(c)}を元に戻す</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-2">
              <Turned c={c} className="text-foreground" />
              <span>書き換えた {m.count(c.rows)} 件を、前の値に戻す。このあとに人が直したものは戻さず、一覧に出す</span>
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={close}>キャンセル</Button>
          <Button onClick={() => { close(); void st.undo(c.id); }}>元に戻す</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
