// 「データの点検」: 左に食い違いのあった項目、右にその行と直し方。直したものは変更の記録に残り、元に戻せる（FixDialog.tsx で確かめてから）。
import { useEffect } from "react";
import { CircleCheckIcon, PlayIcon, RefreshCwIcon, Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { Note, Notice, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Change, Detail } from "./api";
import * as c from "./check";
import type { Checked, Fix, Group, Item, Line } from "./check-api";
import { FixDialog } from "./FixDialog";
import * as m from "./model";
import { Meter, Outcome, Turned } from "./parts";
import * as st from "./state";

export function CheckPage() {
  useEffect(() => void c.read(), []);
  const v = c.result.value;
  const problem = c.problem.value;
  if (v === undefined) return <div className="m-auto p-4">{problem ? <Again /> : <Spinner />}</div>;
  if (!v || (v.running && !c.items.value.length)) return <First v={v} />;
  return (
    <>
      <section aria-label="点検の項目" className="flex w-[clamp(18rem,30vw,26rem)] shrink-0 flex-col border-r bg-background">
        <Head v={v} />
        <div className="min-h-0 flex-1 overflow-y-auto pb-4">{v.groups.map((g) => <Items key={g.id} g={g} running={v.running} />)}</div>
      </section>
      <section aria-label="食い違いの行" className="@container min-w-0 flex-1 overflow-y-auto bg-background">
        <div className="flex max-w-4xl flex-col gap-4 px-6 pt-4 pb-16">
          <Now />
          {c.item.value ? <Rows item={c.item.value} running={v.running} /> : v.running ? <Note className="flex items-center gap-2 py-2"><Spinner className="size-4" />点検中</Note> : <AllWell v={v} />}
        </div>
      </section>
      <FixDialog />
    </>
  );
}

const Again = () => (
  <div className="flex max-w-lg flex-col items-center gap-3">
    <Notice tone="bad">{c.problem.value}</Notice>
    <Button variant="outline" onClick={() => void c.read()}>もう一度</Button>
  </div>
);

/** はじめて開いたとき: 何をするかと、始めるボタン。 */
function First({ v }: { v: Checked | null }) {
  return (
    <section aria-label="データの点検" className="flex min-w-0 flex-1 flex-col items-start gap-4 overflow-y-auto bg-background px-6 py-4">
      <h2 className="text-lg font-semibold">データの点検</h2>
      <p className="max-w-2xl text-sm">設定ファイルにある表を順に読み、食い違いを一覧に出す。登録のないものを指している行、名前と ID の食い違い、識別符号の空と重複、大分類が割れた対象物、同じ名前の登録</p>
      <Note>点検だけでは何も書き換えない。直すのは、一覧を見て選んでから</Note>
      {v ? <Progress v={v} /> : <Button disabled={st.busy.value} onClick={() => void c.start()}><PlayIcon />点検する</Button>}
      {c.problem.value ? <Problem>{c.problem.value}</Problem> : null}
    </section>
  );
}

function Progress({ v }: { v: Checked }) {
  const part = v.total ? v.done / v.total : 0;
  return (
    <div className="flex w-full max-w-md flex-col gap-1.5">
      <div role="progressbar" aria-label="点検の進み具合" aria-valuemin={0} aria-valuemax={v.total} aria-valuenow={v.done} className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${part * 100}%` }} />
      </div>
      <span className="text-sm text-muted-foreground tabular-nums">点検中 {v.done} / {v.total} 項目<span className="block overflow-hidden text-xs text-ellipsis whitespace-nowrap">{v.step}</span></span>
    </div>
  );
}

function Head({ v }: { v: Checked }) {
  const bad = c.items.value.filter((i) => i.lines).length;
  return (
    <div className="flex flex-col gap-2 border-b px-3 py-2.5">
      {v.running ? <Progress v={v} /> : (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm"><b className="font-semibold tabular-nums">{bad ? `${bad} 項目に食い違い` : "食い違いなし"}</b><span className="block text-xs text-muted-foreground tabular-nums">{v.total} 項目を点検（{m.when(v.endedAt ?? v.at, Date.now())}）</span></span>
          <Button variant="outline" size="sm" disabled={st.busy.value || Boolean(st.half.value?.running)} onClick={() => void c.start()}><RefreshCwIcon />もう一度点検</Button>
        </div>
      )}
      {c.stale.value ? <Note>点検のあとに統合あり。もう一度点検すると、今の一覧になる</Note> : null}
      {v.problem ? <Problem>点検が途中で止まった: {v.problem}</Problem> : null}
      {c.problem.value ? <Problem>点検の様子の取得に失敗: {c.problem.value}</Problem> : null}
    </div>
  );
}

/** 組ごとの項目。食い違いのない項目は出さない（読めなかった項目は出す）。 */
function Items({ g, running }: { g: Group; running: boolean }) {
  const list = g.checks.filter((i) => i.lines || i.why);
  return (
    <section aria-label={g.label} className="pt-3">
      <h3 className="px-3 pb-1 text-xs font-semibold text-muted-foreground" title={g.note}>{g.label}</h3>
      {list.length ? list.map((i) => <ItemRow key={i.key} i={i} />) : <p className="flex items-center gap-1.5 px-3 py-1 text-sm text-muted-foreground">{running ? "点検中" : <><CircleCheckIcon className="size-4 text-success" />なし</>}</p>}
    </section>
  );
}
function ItemRow({ i }: { i: Item }) {
  const on = c.at.value === i.key;
  return (
    <button type="button" aria-current={on || undefined} onClick={() => { st.ended.value = null; c.show(i.key); }}
      className={cn("checkItem flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent/50 focus-visible:-outline-offset-2", on && "bg-accent")}>
      <span className="min-w-0 flex-1 break-words"><span className={cn(on && "font-semibold")}>{i.label}</span><span className="block text-xs text-muted-foreground">{i.table}</span></span>
      <span className={cn("shrink-0 tabular-nums", i.why ? "text-xs text-warning" : "text-muted-foreground")}>{i.why ? "読めない" : `${m.count(i.rows)} 件`}</span>
    </button>
  );
}

function AllWell({ v }: { v: Checked }) {
  return <p className="flex items-center gap-2 py-6 text-sm"><CircleCheckIcon className="size-5 text-success" />{v.problem ? "ここまでに食い違いなし" : "食い違いなし"}</p>;
}

// ---- 実行中・終わったあと ----------------------------------------------------------------------------------------

/** 直している間と、直し終わったこと（ほかの変更の途中なら、直せない理由）。 */
function Now() {
  const half = st.half.value;
  const ended = st.ended.value;
  if (half) return <Half h={half} />;
  return ended && st.isFix(ended) ? <Ended d={ended} /> : null;
}
function Half({ h }: { h: Change }) {
  return (
    <section aria-label="実行中の変更" className="flex flex-col gap-2 rounded-md border bg-accent/40 px-4 py-3">
      <h3 className="text-sm font-semibold">{h.running ? `${m.kindWord(h)}を実行中` : "途中で止まった変更あり"}</h3>
      <p className="text-sm"><Turned c={h} /></p>
      <Meter c={h} />
      {h.running ? null : (
        <>
          <Note>{h.problem ? `止まった理由: ${h.problem}。` : ""}続きを終えるか元に戻すまで、ほかは直せない</Note>
          <div className="flex flex-wrap gap-2">
            {h.can.resume ? <Button size="sm" disabled={st.busy.value} onClick={() => void st.resume(h.id)}>続きから</Button> : null}
            {h.can.undo ? <Button variant="outline" size="sm" disabled={st.busy.value} onClick={() => { st.undoing.value = h; }}><Undo2Icon />元に戻す…</Button> : null}
          </div>
        </>
      )}
    </section>
  );
}
function Ended({ d }: { d: Detail }) {
  const back = d.state === "UNDONE";
  return (
    <section aria-label="直した結果" className="flex flex-col gap-2 rounded-md border bg-accent/40 px-4 py-3">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><CircleCheckIcon className="size-4 text-success" />{back ? "元に戻した" : `${m.count(d.rows)} 件を直した`}</h3>
      <p className="text-sm"><Turned c={d} /></p>
      <Outcome d={d} />
      <div className="flex flex-wrap gap-2">
        {d.can.undo ? <Button variant="outline" size="sm" disabled={st.busy.value} onClick={() => { st.undoing.value = d; }}><Undo2Icon />元に戻す…</Button> : null}
        <Button variant="ghost" size="sm" onClick={() => { st.ended.value = null; }}>閉じる</Button>
      </div>
    </section>
  );
}

// ---- 食い違いの行 ----------------------------------------------------------------------------------------------

function Rows({ item, running }: { item: Item; running: boolean }) {
  const l = c.lines.value;
  const rows = l?.key === item.key ? l.rows : [];
  const all = rows.length > 0 && rows.every((r) => c.picked.value.has(r.id));
  const some = rows.some((r) => c.picked.value.has(r.id));
  /** 行ごとに選ぶもの（大分類が割れた対象物の、残す分類）は、行のボタンから。 */
  const each = item.fixes.find((f) => f.pick === "line");
  const can = item.fixes.length > 0;
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold break-words">{item.label}</h2>
        <p className="text-sm text-muted-foreground">{item.table}{item.lines ? ` ${m.count(item.rows)} 件` : ""}{item.note ? `・${item.note}` : ""}</p>
      </div>
      {item.why ? <Notice tone="warn">表の取得に失敗: {item.why}</Notice> : null}
      {item.locked ? <Notice tone="warn">{item.locked}</Notice> : null}
      {can && item.lines ? <Acts item={item} running={running} /> : null}
      {c.linesError.value ? <Problem>行の取得に失敗: {c.linesError.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={() => c.show(item.key)}>もう一度</Button></Problem> : null}
      {!item.lines && !item.why ? <p className="flex items-center gap-2 text-sm"><CircleCheckIcon className="size-5 text-success" />残りなし</p> : null}
      {rows.length ? (
        <table className="checkRows w-full text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              {can ? <th className="w-8 px-1 py-2 text-left"><Checkbox aria-label="出ている行をすべて選ぶ" checked={all ? true : some ? "indeterminate" : false} onCheckedChange={(on) => c.pickAll(on === true)} /></th> : null}
              <th className="px-2 py-2 text-left font-semibold">内容</th>
              <th className="px-2 py-2 text-left font-semibold">ある所</th>
              <th className="px-2 py-2 text-right font-semibold whitespace-nowrap">件数</th>
              {each || item.key === MEMBERS ? <th><span className="sr-only">操作</span></th> : null}
            </tr>
          </thead>
          <tbody>{rows.map((r) => <Row key={r.id} r={r} item={item} can={can} each={each} />)}</tbody>
        </table>
      ) : item.lines && !c.linesError.value ? <Spinner /> : null}
      {l && rows.length < l.total ? <Button variant="ghost" size="sm" className="self-start" onClick={() => void c.more()}>ほか {m.count(l.total - rows.length)} 行を表示</Button> : null}
    </>
  );
}

/** 個体の「同じ名前の登録」: 個体の統合を開ける。 */
const MEMBERS = "same:individuals";

function Row({ r, item, can, each }: { r: Line; item: Item; can: boolean; each: Fix | undefined }) {
  const on = c.picked.value.has(r.id);
  return (
    <tr className={cn("border-b align-top hover:bg-accent/50", on && "bg-accent")}>
      {can ? <td className="px-1 py-2"><Checkbox aria-label={r.what} checked={on} onCheckedChange={(v) => c.pick(r.id, v === true)} /></td> : null}
      <td className="min-w-40 px-2 py-1.5 break-words">{m.shown(r.what)}</td>
      <td className="px-2 py-1.5 break-words text-muted-foreground">{m.shown(r.note)}</td>
      <td className="px-2 py-1.5 text-right tabular-nums">{m.count(r.count)}</td>
      {each ? <td className="py-1 text-right"><Button variant="outline" size="xs" disabled={blocked()} onClick={() => { c.asking.value = { item, fix: each, rows: [r] }; }}>分類を選ぶ…</Button></td> : null}
      {item.key === MEMBERS ? <td className="py-1 text-right">{r.ids?.length ? <Button asChild variant="outline" size="xs"><a href={`#data-manage/individuals/${r.ids.map(encodeURIComponent).join(",")}`}>統合…</a></Button> : null}</td> : null}
    </tr>
  );
}

const blocked = (): boolean => st.busy.value || Boolean(st.half.value) || Boolean(c.result.value?.running);

/** 直し方のボタン（選んだ行。なければ全部。付け替える先を選ぶものは、消えたものごとに先がちがうので、行を選んでから）。 */
function Acts({ item, running }: { item: Item; running: boolean }) {
  const chosen = c.chosen.value;
  const over = chosen.length > c.MOST;
  const which = (f: Fix): boolean => f.pick !== "" && !chosen.length && item.lines > 1;
  const list = item.fixes.filter((f) => f.pick !== "line");
  const all = list.some((f) => !which(f)) ? `全部（${m.count(item.lines)} 行）。一部だけなら、行をチェック` : "付け替える行をチェック";
  if (!list.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {list.map((f, n) => (
        <Button key={f.how} size="sm" variant={n ? "outline" : "default"} disabled={blocked() || over || which(f)} title={which(f) ? "付け替える行をチェックしてから" : undefined} onClick={() => { c.asking.value = { item, fix: f, rows: chosen.length ? chosen : null }; }}>{f.label}…</Button>
      ))}
      <Note>{running ? "点検が終わると直せる" : over ? `選べるのは ${c.MOST} 行まで（全部なら、チェックを外す）` : chosen.length ? `選んだ ${m.count(chosen.length)} 行` : all}</Note>
    </div>
  );
}
