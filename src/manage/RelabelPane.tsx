// 「記録の付け直し」の右の欄: 付け直す先（今ある分類・新しい分類、活動） → 書き換えるもの → 確かめるもの → 理由 → 付け直す。実行中・途中・終わったあとも、ここに出す。
import { useMemo, useState, type ReactNode } from "react";
import { computed } from "@preact/signals-react";
import { TagIcon, Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Check, FieldRow, Note, Notice, Problem } from "@/components/app";
import { Picker } from "@/components/pick";
import type { Detail } from "./api";
import { Half, REASON, TITLE } from "./MergePane";
import { wordList } from "./merges";
import * as m from "./model";
import { ByHand, Facts, Outcome, Part, Turned } from "./parts";
import type { RelabelPreview } from "./relabel-api";
import * as rm from "./relabel-model";
import * as r from "./relabel";
import * as st from "./state";

export function RelabelPane() {
  const half = st.half.value;
  const ended = st.ended.value;
  return (
    <section aria-label="付け直しの内容" className="@container w-[clamp(19rem,31vw,28rem)] shrink-0 overflow-y-auto border-l bg-background">
      <div className="flex flex-col gap-5 px-5 pt-4 pb-16">
        {half ? <Half c={half} next="付け直し" /> : ended && st.isRelabel(ended) ? <Ended d={ended} /> : r.chosen.value ? <Ask n={r.chosen.value} /> : <Empty />}
      </div>
    </section>
  );
}

function Empty() {
  return (
    <div className="flex flex-col gap-3 py-4 text-sm text-muted-foreground">
      <p>左の一覧で、付け直す{r.kind.value.noun}を選択。Shift + クリックで連続して選択</p>
      <p>{r.what.value === "word" ? "選択した観測記録の活動を、一括で書き換え。活動の一覧は変更なし" : "選択した対象物の観測記録の分類を、一括で書き換え。元の分類は残る"}。後から元に戻すことが可能</p>
    </div>
  );
}

// ---- 指定 --------------------------------------------------------------------------------------------------

function Ask({ n }: { n: number }) {
  const { value: p, error, now } = r.preview;
  const to = r.destination.value;
  const isWord = r.what.value === "word";
  return (
    <>
      <div className="flex items-start gap-3">
        <h2 className={`${TITLE} flex-1`}>{isWord ? `${m.count(n)} 件の記録の活動を` : `${m.count(n)} 個の対象物を`}{to ? `「${to}」に付け直し` : "付け直し"}</h2>
        <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={Boolean(st.half.value)} onClick={() => r.pick(new Set())}>選択を解除</Button>
      </div>
      {isWord ? <ToWord /> : <To />}
      {!to ? null
        : error.value ? <Notice tone="warn">{error.value}<Button variant="link" size="sm" className="ml-2 h-auto p-0" onClick={now}>再試行</Button></Notice>
          : p.value ? <Rest p={p.value} /> : <Note className="flex items-center gap-2 py-2"><Spinner className="size-4" />件数を確認中</Note>}
    </>
  );
}

/** 付け直す先: 今ある分類か、新しい分類（名前と上の分類）。 */
function To() {
  const now = r.way.value;
  const classes = r.classList.value.map((n) => ({ value: n.id, label: n.say, words: n.aliases.join(" ") }));
  const row = (id: "pick" | "make", label: string, body: ReactNode) => (
    <div className="border-b px-3 py-2 last:border-b-0">
      <div className="flex items-center gap-2.5 text-sm"><RadioGroupItem id={`to-${id}`} value={id} /><label htmlFor={`to-${id}`} className={now === id ? "flex-1 cursor-pointer font-semibold" : "flex-1 cursor-pointer"}>{label}</label></div>
      {now === id ? <div className="mt-1.5 ml-6.5">{body}</div> : null}
    </div>
  );
  return (
    <Part title="付け直す先">
      <RadioGroup aria-label="付け直す先" value={now} onValueChange={(v) => { r.way.value = v as "pick" | "make"; }} className="gap-0 rounded-md border">
        {row("pick", "既存の分類から選択", <Picker label="付け直す先の分類" none="分類を選択" search className="w-full" wide choices={classes} value={r.target.value ? [r.target.value] : []} onChange={([id]) => { r.target.value = id ?? ""; }} />)}
        {row("make", "新しい分類を作成", (
          <>
            <FieldRow label="名前" labelWidth="4.5rem"><Input aria-label="新しい分類の名前" className="h-8" maxLength={64} value={r.name.value} onChange={(e) => { r.name.value = e.target.value; }} /></FieldRow>
            <FieldRow label="上の分類" labelWidth="4.5rem"><Picker label="上の分類" search className="w-full" wide choices={[{ value: "", label: "なし（大分類として作成）" }, ...classes]} value={[r.parent.value]} onChange={([id]) => { r.above.value = id ?? ""; }} /></FieldRow>
          </>
        ))}
      </RadioGroup>
    </Part>
  );
}

/** 付け直す先の活動: 選んだ記録の大分類の活動か、記入なし。 */
function ToWord() {
  const { value, error, again } = wordList;
  const now = r.word.value;
  const choices = [...r.wordChoices.value.map((w) => ({ value: w.id, label: w.name })), { value: "", label: m.NO_WORD }];
  return (
    <Part title="付け直す先">
      {error.value ? <Problem>活動の取得に失敗: {error.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={again}>再試行</Button></Problem>
        : value.value ? <Picker label="付け直す先の活動" none="活動を選択" search className="w-full" wide choices={choices} value={now === null ? [] : [now]} onChange={([w]) => { r.word.value = w ?? null; }} />
          : <Note className="flex items-center gap-2 py-1"><Spinner className="size-4" />活動の一覧を取得中</Note>}
    </Part>
  );
}

function Rest({ p }: { p: RelabelPreview }) {
  const counting = r.preview.busy.value;
  const own = rm.isWord(p) ? null : p.individuals;
  const rest = rm.isWord(p) ? null : rm.restOf(p, r.rest.value);
  const unlisted = rm.isWord(p) ? rm.unlistedOf(p) : "";
  return (
    <div className={counting ? "flex flex-col gap-5 opacity-60" : "flex flex-col gap-5"} aria-busy={counting}>
      {r.moved.value ? <Notice tone="warn">確認後に内容が変化したため未実行。新しい件数を確認し、再度「付け直し」</Notice> : null}
      <Part title="書き換えるデータ">
        {p.total ? <Facts counts={p.counts} more={{ relabel: { things: p.things, moved: own?.moved ?? 0, made: !rm.isWord(p) && Boolean(p.made) } }} label="書き換えるデータ" to={m.leafOf(p.after)} /> : <Note>付け直す記録なし</Note>}
        {own?.names.length ? <Note>移動する個体: {own.names.join("、")}{own.moved > own.names.length ? ` ほか ${m.count(own.moved - own.names.length)} 個` : ""}</Note> : null}
        {rm.notesOf(p).map((x) => <Note key={x}>{x}</Note>)}
        {rest ? (
          <Check checked={rest.locked || r.rest.value} disabled={rest.locked} onChange={(v) => { r.rest.value = v; }} className="items-start pt-1">
            <span>同じ対象物の、条件外の記録も付け直す{rest.text ? <span className="block text-xs text-muted-foreground">{rest.text}</span> : null}</span>
          </Check>
        ) : null}
      </Part>
      {p.total ? <Part title="確認が必要な項目">{unlisted ? <Note>{unlisted}</Note> : null}<Rules p={p} /><Boards c={p} /></Part> : null}
      <Part title="理由">
        <Input aria-label="理由" maxLength={REASON} placeholder={`例: ${own ? "コンテナ船を貨物船から分けた" : "停泊と係留の使い分けを決めた"}ため（変更の記録に残る）`} value={r.reason.value} onChange={(e) => { r.reason.value = e.target.value; }} />
      </Part>
      <div className="flex items-center gap-3 border-t pt-4">
        <Note className="flex-1">後から元に戻すことが可能</Note>
        <Button id="btnRelabel" disabled={!p.total || counting || r.found.busy.value || st.busy.value} onClick={() => void r.run()}>{st.busy.value ? <Spinner /> : <TagIcon />}付け直し</Button>
      </div>
    </div>
  );
}

/** 元の分類・活動の名前が出てくるダッシュボード・共通の指標（読み終えたら出す）。 */
function Boards({ c }: { c: Pick<RelabelPreview, "kind" | "before" | "after"> }) {
  const uses = useMemo(() => computed(() => r.usesOf(c)), [c]);
  const names = [...new Set(m.namesBefore(c.before, c.after).map(m.leafOf))];
  return names.length ? <ByHand fix={false} uses={uses.value} names={names} /> : null;
}

/** 今は当たっていて、付け直すと当たらなくなる通報の条件。 */
function Rules({ p }: { p: RelabelPreview }) {
  const [open, setOpen] = useState(false);
  const { count, list, why } = p.rules;
  if (why) return <Note>通報の条件は確認不可: {why}</Note>;
  if (!count) return <Note>該当しなくなる通報の条件なし</Note>;
  const about = `付け直した記録は、元の${rm.isWord(p) ? "活動" : "分類"}の条件に該当しなくなる。「${m.leafOf(p.after)}」も通報する場合は、条件の追加が必要`;
  return (
    <>
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <b className="font-semibold text-warning">通報の条件 {m.count(count)} 件</b>
        <span className="text-muted-foreground">付け直した記録が該当しなくなる条件</span>
        <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setOpen(true)}>一覧を表示</Button>
      </p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
          <DialogHeader><DialogTitle>通報の条件 {m.count(count)} 件</DialogTitle><DialogDescription>{about}</DialogDescription></DialogHeader>
          <ul className="min-h-0 overflow-y-auto border-y" aria-label="通報の条件">
            {list.map((x, n) => (
              <li key={`${n} ${x.kind}`} className="flex flex-col gap-0.5 border-b py-2 text-sm last:border-b-0">
                <span className="font-semibold break-words">{rm.ruleWords(x.kind, x.activities)}</span>
                {x.area || x.note ? <span className="text-xs break-words text-muted-foreground">{[x.area, x.note].filter(Boolean).join("・")}</span> : null}
              </li>
            ))}
            {count > list.length ? <li className="py-2 text-sm text-muted-foreground">ほか {m.count(count - list.length)} 件</li> : null}
          </ul>
          <DialogFooter><Button onClick={() => setOpen(false)}>閉じる</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ---- 終わったあと --------------------------------------------------------------------------------------------

function Ended({ d }: { d: Detail }) {
  const back = d.state === "UNDONE";
  return (
    <>
      <h2 className={TITLE}>{back ? "元に戻した" : "付け直しが完了"}</h2>
      <p className="text-sm"><Turned c={d} /></p>
      <Outcome d={d} />
      {back ? null : <Part title="確認が必要な項目"><Boards c={d} /></Part>}
      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button onClick={() => { st.ended.value = null; }}>続けて付け直し</Button>
        <Button variant="outline" onClick={() => st.show("changes")}>変更の記録</Button>
        {d.can.undo ? <Button variant="outline" disabled={st.busy.value} onClick={() => { st.undoing.value = d; }}><Undo2Icon />元に戻す…</Button> : null}
      </div>
    </>
  );
}
