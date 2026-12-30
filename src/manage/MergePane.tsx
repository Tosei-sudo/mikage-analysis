// 「分類の統合」の右の欄: 残す分類を選ぶ → 一緒に書き換えるものの件数 → 両方に値がある項目 → 理由 → 統合する。実行中・途中・終わったあとも、ここに出す。
import { MergeIcon, PlusIcon, Undo2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Check, Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { BOTH, type Change, type Choice, type Detail, type Preview } from "./api";
import * as m from "./model";
import { ByHand, Facts, Meter, Outcome, Part, Turned } from "./parts";
import { alikeTo } from "./similar";
import * as st from "./state";

const REASON = 500;
const TITLE = "text-lg font-semibold break-words";

export function MergePane() {
  const half = st.half.value;
  const ended = st.ended.value;
  const picked = st.picked.value;
  return (
    <section aria-label="統合の内容" className="@container min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="flex max-w-3xl flex-col gap-5 px-6 pt-4 pb-16">
        {half ? <Half c={half} /> : ended ? <Ended d={ended} /> : !picked.length ? <Empty /> : picked.length === 1 ? <Alone n={picked[0]} /> : <Ask />}
      </div>
    </section>
  );
}

function Empty() {
  const n = st.groups.value.length;
  return (
    <div className="flex flex-col items-start gap-3 py-6 text-sm text-muted-foreground">
      <p>左の表で、統合する分類をすべてチェック。どれを残すかは、このあとここで選択</p>
      <p>観測記録・通報の条件・ナレッジなど、分類を指しているデータを一緒に書き換え。あとから元に戻せる</p>
      {n && st.tab.value === "classes" ? <Button variant="outline" size="sm" onClick={() => { st.tab.value = "similar"; }}>似た名前の組 {n} を見る</Button> : null}
    </div>
  );
}

/** 1 つだけチェックしたとき: 似た名前の分類から足せる。 */
function Alone({ n }: { n: m.Node }) {
  const alike = alikeTo(st.groups.value, n).slice(0, 8);
  return (
    <>
      <h2 className={TITLE}>「{n.name}」と統合する分類を選ぶ</h2>
      <p className="text-sm text-muted-foreground">{m.shown(n.key)}（記録 {m.count(n.row.below)} 件）{n.row.aliases.length ? `・別名 ${n.row.aliases.join("、")}` : ""}</p>
      <p className="text-sm">左の表で、同じ意味の分類にチェックを追加</p>
      {alike.length ? (
        <Part title="似た名前の分類">
          <ul className="rounded-md border">
            {alike.map((x) => (
              <li key={x.n.row.id} className="flex items-center gap-3 border-b px-3 py-1.5 text-sm last:border-b-0">
                <span className="min-w-0 flex-1 break-words">{m.shown(x.n.key)}{x.why ? <span className="ml-1.5 text-xs text-muted-foreground">{x.why}</span> : null}</span>
                <span className="text-muted-foreground tabular-nums">{m.count(x.n.row.below)} 件</span>
                <Button variant="outline" size="xs" aria-label={`${m.shown(x.n.key)} を足す`} onClick={() => st.check(x.n.row.id, true)}><PlusIcon />足す</Button>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </>
  );
}

// ---- 指定 --------------------------------------------------------------------------------------------------

function Ask() {
  const kept = st.kept.value!;
  const sources = st.sources.value;
  const p = st.preview.value;
  const error = st.previewError.value;
  return (
    <>
      <div className="flex items-start gap-3">
        <h2 className={cn(TITLE, "flex-1")}>{sources.length + 1} つの分類を「{kept.name}」に統合</h2>
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={st.clear}>チェックをすべて外す</Button>
      </div>
      <Keep />
      {sources.length > m.MOST ? <Notice tone="warn">一度に統合できるのは、残す分類のほかに {m.MOST} 個まで（今 {sources.length} 個）</Notice>
        : error ? <Notice tone="warn">{error}<Button variant="link" size="sm" className="ml-2 h-auto p-0" onClick={st.countNow}>もう一度</Button></Notice>
          : p ? <Rest p={p} /> : <Note className="flex items-center gap-2 py-2"><Spinner className="size-4" />件数を確認中</Note>}
    </>
  );
}

/** 残す分類。 */
function Keep() {
  const picked = st.picked.value;
  return (
    <Part title="残す分類">
      <RadioGroup aria-label="残す分類" value={st.kept.value!.row.id} onValueChange={(id) => { st.keeping.value = id; }} className="gap-0 rounded-md border">
        {[...picked].sort((a, b) => b.row.below - a.row.below).map((n) => {
          const why = m.blocked(n, picked);
          return (
            <div key={n.row.id} className="flex items-center gap-2.5 border-b px-3 py-2 text-sm last:border-b-0">
              <RadioGroupItem id={`keep-${n.row.id}`} value={n.row.id} disabled={Boolean(why)} />
              <label htmlFor={`keep-${n.row.id}`} className={cn("min-w-0 flex-1 cursor-pointer break-words", n === st.kept.value && "font-semibold", why && "cursor-default text-muted-foreground")}>
                {m.shown(n.key)}{why ? <span className="ml-2 text-xs">{why}</span> : null}
              </label>
              <span className="shrink-0 text-muted-foreground tabular-nums">記録 {m.count(n.row.below)} 件</span>
              <Button variant="ghost" size="icon-xs" className="text-muted-foreground" title="チェックを外す" aria-label={`${m.shown(n.key)} のチェックを外す`} onClick={() => st.check(n.row.id, false)}><XIcon /></Button>
            </div>
          );
        })}
      </RadioGroup>
    </Part>
  );
}

function Rest({ p }: { p: Preview }) {
  const kept = st.kept.value!;
  const sources = st.sources.value;
  const counting = st.counting.value;
  const names = m.keepable(sources, kept);
  return (
    <div className={cn("flex flex-col gap-5", counting && "opacity-60")} aria-busy={counting}>
      {st.moved.value ? <Notice tone="warn">確認のあとに件数が変化。まだ統合していない。新しい件数を確かめて、もう一度「統合する」</Notice> : null}
      <Part title="一緒に書き換えるもの">
        <Facts counts={p.counts} below={p.below} individuals={p.individuals} label="一緒に書き換えるもの" />
        {p.deleted ? <Note>観測記録のうち {m.count(p.deleted)} 件は削除済み（復元したときのために書き換え）</Note> : null}
        <ByHand uses={st.uses.value} names={[...new Set(sources.map((n) => n.name))]} />
      </Part>
      {p.others ? (
        <Part title="元の大分類に残る記録">
          <Check checked={st.together.value} onChange={(v) => { st.together.value = v; }} className="items-start">
            <span>同じ対象物のほかの記録 {m.count(p.others.rows)} 件も「{kept.row.path[0]}」に移す{p.others.names.length ? <span className="block text-xs text-muted-foreground">{p.others.names.join("、")}</span> : null}</span>
          </Check>
        </Part>
      ) : null}
      {p.choices.length ? <Part title="両方に値がある項目">{p.choices.map((c) => <Pick key={c.key} c={c} after={p.after} />)}</Part> : null}
      <Part title="理由">
        <Input aria-label="理由" maxLength={REASON} placeholder="例: 同じ意味の分類が分かれていたため（変更の記録に残る）" value={st.reason.value} onChange={(e) => { st.reason.value = e.target.value; }} />
      </Part>
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        {names.length ? <Check checked={st.keepNames.value} onChange={(v) => { st.keepNames.value = v; }} className="min-w-0 flex-1">{names.slice(0, 4).map((x) => `「${x}」`).join("")}{names.length > 4 ? `ほか ${names.length - 4} つ` : ""}を「{kept.name}」の別名に残す</Check> : <span className="flex-1" />}
        <Button id="btnMerge" disabled={counting || st.busy.value} onClick={() => void st.merge()}>{st.busy.value ? <Spinner /> : <MergeIcon />}統合する</Button>
      </div>
    </div>
  );
}

/** 両方にあってちがう項目の、どれを残すか。 */
function Pick({ c, after }: { c: Choice; after: string }) {
  const now = st.chosenOf(c);
  const both = m.together(c.options);
  const row = (id: string, words: string, whose: string) => (
    <div key={id} className="flex items-start gap-2.5 text-sm">
      <RadioGroupItem id={`${c.key}-${id}`} value={id} className="mt-0.5" />
      <label htmlFor={`${c.key}-${id}`} className="min-w-0 flex-1 cursor-pointer">
        <span className="line-clamp-4 break-words whitespace-pre-wrap" title={words}>{words}</span>
        {whose ? <span className="block text-xs text-muted-foreground">{whose}</span> : null}
      </label>
    </div>
  );
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3 border-b pb-2.5 last:border-b-0">
      <div className="text-sm text-muted-foreground">{c.label}{c.kind && c.kind !== after ? <span className="block text-xs">{m.shown(c.kind)}</span> : null}</div>
      <RadioGroup aria-label={`${c.label}${c.kind === after ? "" : `（${m.shown(c.kind)}）`}`} value={now} onValueChange={(v) => { st.choices.value = { ...st.choices.peek(), [c.key]: v }; }} className="gap-1.5">
        {c.both ? row(BOTH, both ? `両方を合わせる（${both}）` : "両方を合わせる", "") : null}
        {c.options.map((o) => row(o.id, o.text, `${o.kinds.map(m.leafOf).join("・")}${o.kinds.includes(after) ? "（残す分類）" : ""}`))}
      </RadioGroup>
    </div>
  );
}

// ---- 実行中・途中・終わったあと ----------------------------------------------------------------------------------

function Half({ c }: { c: Change }) {
  const undoing = c.state === "UNDOING";
  const mine = c.by.toUpperCase() === st.home.value!.user.toUpperCase();
  return (
    <>
      <h2 className={TITLE}>{c.running ? (undoing ? "元に戻している" : "統合を実行中") : "途中で止まった変更あり"}</h2>
      <p className="text-sm"><Turned c={c} />{mine ? "" : <span className="ml-2 text-muted-foreground">（{st.nameOf(c.by)}）</span>}</p>
      <Meter c={c} />
      {c.running ? <Note>{mine ? "ページを閉じても続く。QGIS を閉じると途中で止まり、あとで「続きから」" : "終わるまで、次の統合は不可"}</Note> : (
        <>
          <Notice tone="warn">{c.problem ? `止まった理由: ${c.problem}\n` : ""}途中の記録も、統合する分類か残す分類のどちらかとして読める。次の統合は、続きを終えるか、元に戻してから</Notice>
          <div className="flex flex-wrap gap-2">
            {c.can.resume ? <Button disabled={st.busy.value} onClick={() => void st.resume(c.id)}>{undoing ? "元に戻す続きから" : "続きから"}</Button> : null}
            {c.can.undo ? <Button variant="outline" disabled={st.busy.value} onClick={() => { st.undoing.value = c; }}><Undo2Icon />元に戻す…</Button> : null}
          </div>
        </>
      )}
    </>
  );
}

function Ended({ d }: { d: Detail }) {
  const back = d.state === "UNDONE";
  return (
    <>
      <h2 className={TITLE}>{back ? "元に戻した" : "統合が完了"}</h2>
      <p className="text-sm"><Turned c={d} /></p>
      <Outcome d={d} />
      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button onClick={st.clear}>続けて統合</Button>
        <Button variant="outline" onClick={() => st.show("changes")}>変更の記録</Button>
        {d.can.undo ? <Button variant="outline" disabled={st.busy.value} onClick={() => { st.undoing.value = d; }}><Undo2Icon />元に戻す…</Button> : null}
      </div>
    </>
  );
}
