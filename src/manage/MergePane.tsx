// 「分類の統合」「活動の統合」「個体の統合」の右の欄: 残すものを選ぶ → 一緒に書き換えるものの件数 → 両方に値がある項目 → 理由 → 統合する。実行中・途中・終わったあとも、ここに出す。
import { batch } from "@preact/signals-react";
import { ArrowLeftIcon, MergeIcon, PlusIcon, Undo2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Check, Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { BOTH, type Change, type Choice, type Detail, type Preview } from "./api";
import * as m from "./model";
import { ByHand, Facts, Meter, Outcome, Part, Turned } from "./parts";
import type { Merge } from "./merge";
import { alikeTo } from "./similar";
import * as st from "./state";

export const REASON = 500;
export const TITLE = "text-lg font-semibold break-words";

/** 「新しく増えた項目」から開いたときの、項目に戻るボタン。done: 統合が終わったあとの言い方。 */
export interface Back { to: string; done: string; go: () => void }

export function MergePane({ x, back }: { x: Merge; back?: Back }) {
  const half = st.half.value;
  const ended = st.ended.value;
  const n = x.picked.value.length;
  return (
    <section aria-label="統合の内容" className="@container min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="flex max-w-3xl flex-col gap-5 px-6 pt-4 pb-16">
        {half ? <Half c={half} /> : ended && ended.kind === x.spec.kind ? <Ended d={ended} x={x} back={back} /> : n ? <Ask x={x} back={back} /> : <Empty x={x} />}
      </div>
    </section>
  );
}

const ABOUT: Record<string, string> = {
  分類: "観測記録・通報の条件・ナレッジなど、分類を指しているデータを一緒に書き換え。あとから元に戻せる",
  活動: "分類の活動・観測記録・通報の条件・練習の正解を一緒に書き換え。1 つだけチェックすると、言葉の変更もできる。あとから元に戻せる",
  個体: "観測記録・候補の種別・ナレッジの記事などを、残す個体に付け替え。あとから元に戻せる",
};
function Empty({ x }: { x: Merge }) {
  const { noun, groups } = x.spec;
  const n = groups.value.length;
  return (
    <div className="flex flex-col items-start gap-3 py-6 text-sm text-muted-foreground">
      <p>左の表で、統合する{noun}をすべてチェック。どれを残すかは、このあとここで選択</p>
      <p>{ABOUT[noun]}</p>
      {n && x.tab.value === "all" ? <Button variant="outline" size="sm" onClick={() => { x.tab.value = "similar"; }}>似た名前の組 {n} を見る</Button> : null}
    </div>
  );
}

// ---- 指定 --------------------------------------------------------------------------------------------------

function Ask({ x, back }: { x: Merge; back?: Back }) {
  const { noun, open } = x.spec;
  const picked = x.picked.value;
  const kept = x.kept.value;
  const sources = x.sources.value;
  const p = x.preview.value;
  const error = x.previewError.value;
  const alone = picked.length === 1;
  const title = !kept ? `残す${noun}を入力` : !sources.length ? `「${picked[0].name}」と統合する${noun}を選ぶ` : alone ? `「${picked[0].name}」を「${kept.name}」に変更` : `${picked.length} つの${noun}を「${kept.name}」に統合`;
  return (
    <>
      {back ? <Button variant="ghost" size="sm" className="-mb-3 -ml-2 self-start text-muted-foreground" onClick={back.go}><ArrowLeftIcon />{back.to}</Button> : null}
      <div className="flex items-start gap-3">
        <h2 className={cn(TITLE, "flex-1")}>{title}</h2>
        {back ? null : <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={x.clear}>チェックをすべて外す</Button>}
      </div>
      {alone && !open ? <p className="text-sm text-muted-foreground">{picked[0].say}（記録 {m.count(picked[0].rows)} 件）{picked[0].aliases.length ? `・別名 ${picked[0].aliases.join("、")}` : ""}</p> : <Keep x={x} />}
      {!sources.length || !kept ? (alone && kept ? <Alike x={x} t={picked[0]} /> : null)
        : sources.length > m.MOST ? <Notice tone="warn">一度に統合できるのは、残す{noun}のほかに {m.MOST} 個まで（今 {sources.length} 個）</Notice>
          : error ? <Notice tone="warn">{error}<Button variant="link" size="sm" className="ml-2 h-auto p-0" onClick={x.countNow}>もう一度</Button></Notice>
            : p ? <Rest x={x} p={p} kept={kept} /> : <Note className="flex items-center gap-2 py-2"><Spinner className="size-4" />件数を確認中</Note>}
    </>
  );
}

/** 1 つだけチェックしたとき: 似た名前のものから足せる。 */
function Alike({ x, t }: { x: Merge; t: m.Thing }) {
  const { noun, groups, open } = x.spec;
  const alike = alikeTo(groups.value, t).slice(0, 8);
  return (
    <>
      <p className="text-sm">左の表で、同じ{noun === "個体" ? "もの" : `意味の${noun}`}にチェックを追加{open ? "。言葉を変えるだけなら、「ほかの言葉」に入力" : ""}</p>
      {alike.length ? (
        <Part title={`似た名前の${noun}`}>
          <ul className="rounded-md border">
            {alike.map((a) => (
              <li key={a.n.id} className="flex items-center gap-3 border-b px-3 py-1.5 text-sm last:border-b-0">
                <span className="min-w-0 flex-1 break-words">{a.n.say}{a.why ? <span className="ml-1.5 text-xs text-muted-foreground">{a.why}</span> : null}</span>
                <span className="text-muted-foreground tabular-nums">{m.count(a.n.rows)} 件</span>
                <Button variant="outline" size="xs" aria-label={`${a.n.say} を足す`} onClick={() => x.check(a.n.id, true)}><PlusIcon />足す</Button>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </>
  );
}

/** ほかの言葉を選んだ印（ID と重ならない）。 */
const OTHER = "\u0000";
/** 残すもの。活動は、ほかの言葉も書ける。 */
function Keep({ x }: { x: Merge }) {
  const picked = x.picked.value;
  const { noun, open } = x.spec;
  const other = x.other.value;
  const now = other !== null ? OTHER : x.kept.value?.id ?? "";
  const pick = (id: string) => batch(() => {
    x.other.value = id === OTHER ? other ?? "" : null;
    if (id !== OTHER) x.keeping.value = id;
  });
  return (
    <Part title={`残す${noun}`}>
      <RadioGroup aria-label={`残す${noun}`} value={now} onValueChange={pick} className="gap-0 rounded-md border">
        {[...picked].sort((a, b) => b.rows - a.rows).map((t) => {
          const why = x.why(t, picked);
          return (
            <div key={t.id} className="flex items-center gap-2.5 border-b px-3 py-2 text-sm last:border-b-0">
              <RadioGroupItem id={`keep-${t.id}`} value={t.id} disabled={Boolean(why)} />
              <label htmlFor={`keep-${t.id}`} className={cn("min-w-0 flex-1 cursor-pointer break-words", t.id === now && "font-semibold", why && "cursor-default text-muted-foreground")}>
                {t.say}{why ? <span className="ml-2 text-xs">{why}</span> : null}
              </label>
              <span className="shrink-0 text-muted-foreground tabular-nums">記録 {m.count(t.rows)} 件</span>
              <Button variant="ghost" size="icon-xs" className="text-muted-foreground" title="チェックを外す" aria-label={`${t.say} のチェックを外す`} onClick={() => x.check(t.id, false)}><XIcon /></Button>
            </div>
          );
        })}
        {open ? (
          <div className="flex items-center gap-2.5 px-3 py-1.5 text-sm">
            <RadioGroupItem id="keep-other" value={OTHER} />
            <label htmlFor="keep-other" className="shrink-0 cursor-pointer">ほかの言葉</label>
            <Input aria-label="残す言葉" className="h-7 max-w-64" maxLength={64} placeholder="残す言葉を入力" value={other ?? ""} onFocus={() => { if (other === null) pick(OTHER); }} onChange={(e) => { x.other.value = e.target.value; }} />
          </div>
        ) : null}
      </RadioGroup>
    </Part>
  );
}

function Rest({ x, p, kept }: { x: Merge; p: Preview; kept: m.Thing }) {
  const { aliases, noun } = x.spec;
  const sources = x.sources.value;
  const counting = x.counting.value;
  const names = aliases ? m.keepable(sources, kept) : [];
  return (
    <div className={cn("flex flex-col gap-5", counting && "opacity-60")} aria-busy={counting}>
      {x.moved.value ? <Notice tone="warn">確認のあとに件数が変化。まだ統合していない。新しい件数を確かめて、もう一度「統合する」</Notice> : null}
      <Part title="一緒に書き換えるもの">
        <Facts counts={p.counts} more={p} label="一緒に書き換えるもの" />
        {p.deleted ? <Note>観測記録のうち {m.count(p.deleted)} 件は削除済み（復元したときのために書き換え）</Note> : null}
        <ByHand uses={x.uses.value} names={[...new Set(sources.map((n) => n.name))]} />
      </Part>
      {p.others ? (
        <Part title="元の大分類に残る記録">
          <Check checked={x.together.value} onChange={(v) => { x.together.value = v; }} className="items-start">
            <span>同じ対象物のほかの記録 {m.count(p.others.rows)} 件も「{m.pathOf(p.after)[0]}」に移す{p.others.names.length ? <span className="block text-xs text-muted-foreground">{p.others.names.join("、")}</span> : null}</span>
          </Check>
        </Part>
      ) : null}
      {p.choices.length ? <Part title="両方に値がある項目">{p.choices.map((c) => <Pick key={c.key} x={x} c={c} after={p.after} noun={noun} />)}</Part> : null}
      <Part title="理由">
        <Input aria-label="理由" maxLength={REASON} placeholder={`例: 同じ${noun === "個体" ? "ものの個体" : `意味の${noun}`}が分かれていたため（変更の記録に残る）`} value={x.reason.value} onChange={(e) => { x.reason.value = e.target.value; }} />
      </Part>
      {p.twice ? <Twice twice={p.twice} /> : null}
      <div className="flex flex-wrap items-center gap-3 border-t pt-4">
        {names.length ? <Check checked={x.keepNames.value} onChange={(v) => { x.keepNames.value = v; }} className="min-w-0 flex-1">{names.slice(0, 4).map((t) => `「${t}」`).join("")}{names.length > 4 ? `ほか ${names.length - 4} つ` : ""}を「{kept.name}」の別名に残す</Check> : <span className="flex-1" />}
        <Button id="btnMerge" disabled={counting || st.busy.value} onClick={() => void x.run()}>{st.busy.value ? <Spinner /> : <MergeIcon />}統合する</Button>
      </div>
    </div>
  );
}

/** 同じ画像に両方の記録がある: 1 枚に同じ個体は 2 度写らないので、別の個体のおそれ。 */
function Twice({ twice }: { twice: NonNullable<Preview["twice"]> }) {
  const more = twice.images - twice.list.length;
  return (
    <Notice tone="warn">
      <b className="font-semibold">別の個体のおそれ: 同じ画像に両方の記録がある（{m.count(twice.images)} 枚）</b>
      {"\n"}二重に記録しただけなら、そのまま統合してよい
      <ul aria-label="両方の記録がある画像" className="mt-1 max-h-40 list-disc overflow-y-auto pl-5">
        {twice.list.map((t) => <li key={t.image} className="break-all">{t.image}（{t.names.join("・")}）</li>)}
        {more > 0 ? <li>ほか {m.count(more)} 枚</li> : null}
      </ul>
    </Notice>
  );
}

/** 両方にあってちがう項目の、どれを残すか。 */
function Pick({ x, c, after, noun }: { x: Merge; c: Choice; after: string; noun: string }) {
  const now = x.chosenOf(c);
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
      <RadioGroup aria-label={`${c.label}${c.kind === after ? "" : `（${m.shown(c.kind)}）`}`} value={now} onValueChange={(v) => { x.choices.value = { ...x.choices.peek(), [c.key]: v }; }} className="gap-1.5">
        {c.both ? row(BOTH, both ? `両方を合わせる（${both}）` : "両方を合わせる", "") : null}
        {c.options.map((o) => row(o.id, o.text, `${o.kinds.map(m.leafOf).join("・")}${o.kinds.includes(after) ? `（残す${noun}）` : ""}`))}
      </RadioGroup>
    </div>
  );
}

// ---- 実行中・途中・終わったあと ----------------------------------------------------------------------------------

/** 実行中・途中の変更。next: 終わるまでできないこと。 */
export function Half({ c, next = "統合" }: { c: Change; next?: string }) {
  const undoing = c.state === "UNDOING";
  const mine = c.by.toUpperCase() === st.home.value!.user.toUpperCase();
  return (
    <>
      <h2 className={TITLE}>{c.running ? (undoing ? "元に戻している" : `${st.isMerge(c) ? "統合" : m.kindWord(c)}を実行中`) : "途中で止まった変更あり"}</h2>
      <p className="text-sm"><Turned c={c} />{mine ? "" : <span className="ml-2 text-muted-foreground">（{st.nameOf(c.by)}）</span>}</p>
      <Meter c={c} />
      {c.running ? <Note>{mine ? "ページを閉じても続く。QGIS を閉じると途中で止まり、あとで「続きから」" : `終わるまで、次の${next}は不可`}</Note> : (
        <>
          <Notice tone="warn">{c.problem ? `止まった理由: ${c.problem}\n` : ""}途中の記録も、前か後のどちらかとして読める。次の{next}は、続きを終えるか、元に戻してから</Notice>
          <div className="flex flex-wrap gap-2">
            {c.can.resume ? <Button disabled={st.busy.value} onClick={() => void st.resume(c.id)}>{undoing ? "元に戻す続きから" : "続きから"}</Button> : null}
            {c.can.undo ? <Button variant="outline" disabled={st.busy.value} onClick={() => { st.undoing.value = c; }}><Undo2Icon />元に戻す…</Button> : null}
          </div>
        </>
      )}
    </>
  );
}

function Ended({ d, x, back }: { d: Detail; x: Merge; back?: Back }) {
  const undone = d.state === "UNDONE";
  return (
    <>
      <h2 className={TITLE}>{undone ? "元に戻した" : "統合が完了"}</h2>
      <p className="text-sm"><Turned c={d} /></p>
      <Outcome d={d} />
      <div className="flex flex-wrap gap-2 border-t pt-4">
        {back ? <Button onClick={back.go}>{undone ? back.to : back.done}</Button> : <Button onClick={x.clear}>続けて統合</Button>}
        <Button variant="outline" onClick={() => st.show("changes")}>変更の記録</Button>
        {d.can.undo ? <Button variant="outline" disabled={st.busy.value} onClick={() => { st.undoing.value = d; }}><Undo2Icon />元に戻す…</Button> : null}
      </div>
    </>
  );
}
