// 「新しく増えた項目」（tsudo 2026-12-31「新しく増えた項目の確認」。決まりは QGIS_SKYWATCH の docs/features/data-management.md）:
// 左に増えた分類・活動・個体、右にその使われ方と、似た名前・同じ段のほかのもの。1 つずつ「このまま」か「統合…」（統合の欄をそのまま右に出す）。
import { type ReactNode, useEffect, useRef, useState } from "react";
import { CheckIcon, CircleCheckIcon, PlayIcon, Undo2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Check, Note, Notice, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import * as m from "./model";
import { MergePane } from "./MergePane";
import * as ms from "./merges";
import * as nw from "./news";
import type { Item, Kept, News, Type } from "./news-api";
import * as n from "./news-model";
import { Fact, Halfway, Part, lastDay } from "./parts";
import * as st from "./state";

/** はじめに出す行の数（一覧・同じ段のほかのもの）。 */
const [FIRST, BESIDES] = [300, 30];

export function NewsPage() {
  const v = nw.news.value;
  const error = nw.list.error.value;
  if (!v) {
    return error ? (
      <div className="m-auto flex max-w-lg flex-col items-center gap-3 p-4">
        <Notice tone="bad">{error}</Notice>
        <Button variant="outline" onClick={nw.list.again}>もう一度</Button>
      </div>
    ) : <div className="m-auto p-4"><Spinner /></div>;
  }
  if (!v.started) return <First v={v} />;
  const x = nw.pane.value;
  const r = nw.current.value;
  return (
    <>
      <section aria-label="増えた項目の一覧" className="flex w-[clamp(22rem,38vw,34rem)] shrink-0 flex-col border-r bg-background">
        <Head />
        {error ? <Problem className="px-3 py-2">一覧の取得に失敗: {error}</Problem> : null}
        {v.why ? <Notice tone="warn" className="m-2">活動の一部が出ていない: {v.why}</Notice> : null}
        <List v={v} />
      </section>
      {x ? <MergePane x={x} back={{ to: r ? `「${r.i.name}」に戻る` : "一覧に戻る", done: r ? "次の項目へ" : "一覧に戻る", go: nw.leave }} /> : <Pane r={r} />}
    </>
  );
}

// ---- 始める前 --------------------------------------------------------------------------------------------------

/** いつから増えたものを見るか。始めるのは 1 回だけで、あとから変えられない。 */
function First({ v }: { v: News }) {
  const [days, setDays] = useState(30);
  return (
    <section aria-label="新しく増えた項目" className="flex min-w-0 flex-1 flex-col items-start gap-4 overflow-y-auto bg-background px-6 py-4">
      <h2 className="text-lg font-semibold">新しく増えた項目</h2>
      <p className="max-w-2xl text-sm">新しい分類・活動・個体を、登録した人と似た名前つきで一覧に出す。1 つずつ「このまま」か「統合」を選ぶ。登録は今までどおり誰でもでき、確認の前でも使える</p>
      <Part title="いつから増えたものを見るか">
        <RadioGroup aria-label="いつから増えたものを見るか" value={String(days)} onValueChange={(d) => setDays(Number(d))} className="w-full max-w-md gap-0 rounded-md border">
          {v.choices.map((c) => (
            <div key={c.days} className="flex items-center gap-2.5 border-b px-3 py-2 text-sm last:border-b-0">
              <RadioGroupItem id={`since-${c.days}`} value={String(c.days)} />
              <label htmlFor={`since-${c.days}`} className="flex-1 cursor-pointer">{c.days ? `${c.days} 日前から` : "今日から"}</label>
              <span className="text-muted-foreground tabular-nums">{c.days ? `未確認 ${m.count(c.count)} 件` : "未確認 0 件で開始"}</span>
            </div>
          ))}
        </RadioGroup>
        <Note>それより前からあるものと、登録日の分からないものは、確認済みとして扱う。始めたあとは変えられない</Note>
      </Part>
      {v.why ? <Notice tone="warn">活動の記録の取得に失敗: {v.why}</Notice> : null}
      <Button disabled={st.busy.value || Boolean(v.why)} onClick={() => void nw.start(days)}>{st.busy.value ? <Spinner /> : <PlayIcon />}始める</Button>
    </section>
  );
}

// ---- 左の一覧 --------------------------------------------------------------------------------------------------

const TYPES: readonly Type[] = ["class", "word", "member"];

function Head() {
  const all = nw.rows.value;
  const kept = nw.side.value === "kept";
  const shown = nw.shown.value.length;
  const picked = nw.picked.value;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
        <Tabs value={nw.type.value || "all"} onValueChange={(v) => { nw.leave(); nw.type.value = v === "all" ? "" : v as Type; }}>
          <TabsList aria-label="種類">
            <TabsTrigger value="all">すべて {m.count(all.length)}</TabsTrigger>
            {TYPES.map((t) => <TabsTrigger key={t} value={t}>{n.TYPE_WORD[t]} {m.count(all.filter((r) => r.i.type === t).length)}</TabsTrigger>)}
          </TabsList>
        </Tabs>
        <Tabs value={nw.side.value} onValueChange={(v) => { nw.leave(); nw.side.value = v as "news" | "kept"; }}>
          <TabsList aria-label="並べるもの">
            <TabsTrigger value="news">未確認</TabsTrigger>
            <TabsTrigger value="kept">確認済み</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-3 py-1">
        <div className="flex items-center gap-2 text-sm">
          <Checkbox aria-label="すべて選ぶ" disabled={!shown} checked={picked.length ? (picked.length === shown ? true : "indeterminate") : false} onCheckedChange={(on) => nw.pickAll(on === true)} />
          {picked.length ? (
            <Button size="sm" disabled={st.busy.value} onClick={() => void (kept ? nw.back : nw.keep)(picked.map((r) => r.i))}>
              {kept ? <Undo2Icon /> : <CheckIcon />}選んだ {m.count(picked.length)} 件を{kept ? "未確認に戻す" : "このままにする"}
            </Button>
          ) : <span className="text-muted-foreground">すべて選ぶ</span>}
        </div>
        <Check checked={nw.plain.value} onChange={(v) => { nw.leave(); nw.plain.value = v; }}>似た名前のないものだけ</Check>
      </div>
    </>
  );
}

function List({ v }: { v: News }) {
  const [most, setMost] = useState(FIRST);
  const rows = nw.shown.value;
  const now = nw.current.value?.key;
  const kept = nw.side.value === "kept";
  const none = nw.rows.value.length ? "当てはまる項目なし" : kept ? "確認済みの項目なし" : "";
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {rows.length ? <ul aria-label={kept ? "確認済みの項目" : "未確認の項目"}>{rows.slice(0, most).map((r) => <Row key={r.key} r={r} on={r.key === now} />)}</ul>
        : none ? <Note className="p-6 text-center">{none}</Note> : <p className="flex items-center justify-center gap-2 p-6 text-sm"><CircleCheckIcon className="size-5 text-success" />未確認の項目なし</p>}
      {rows.length > most ? <Button variant="ghost" size="sm" className="m-2" onClick={() => setMost(most + FIRST)}>ほか {m.count(rows.length - most)} 件を表示</Button> : null}
      <Note className="px-3 py-2">{m.when(v.started!.since, Date.now())} から増えた項目（開始 {m.when(v.started!.at, Date.now())} {v.started!.by}）</Note>
    </div>
  );
}

function Row({ r, on }: { r: n.Row; on: boolean }) {
  const { i, t, alike } = r;
  const at = useRef<HTMLLIElement>(null);
  useEffect(() => { if (on) at.current?.scrollIntoView?.({ block: "nearest" }); }, [on]);
  return (
    <li ref={at} className={cn("newsRow flex border-b hover:bg-accent/50", on && "bg-accent")}>
      <span className="py-2.5 pr-2 pl-3"><Checkbox aria-label={`${n.TYPE_WORD[i.type]} ${i.name} を選ぶ`} checked={nw.picked.value.includes(r)} onCheckedChange={(v) => nw.pick(r.key, v === true)} /></span>
      <button type="button" aria-current={on || undefined} onClick={() => nw.open(r.key)} className="flex min-w-0 flex-1 items-start gap-3 py-2 pr-3 text-left text-sm focus-visible:-outline-offset-2">
        <span className="shrink-0 text-muted-foreground">{n.TYPE_WORD[i.type]}</span>
        <span className="min-w-0 flex-1 break-words">
          <Named i={i} />{i.typed ? <Typed /> : null}
          <span className="block text-xs text-muted-foreground">{n.whoWord(i) || "登録者不明"}</span>
        </span>
        <span className="flex shrink-0 flex-col items-end text-muted-foreground tabular-nums">
          {t ? <span>{m.count(t.rows)} 件<span className="ml-3 inline-block min-w-10 text-right" title="最後の記録の撮像日時">{lastDay(t.last)}</span></span> : null}
          {alike.length ? <span className="text-xs font-semibold text-warning">似た名前 {alike.length}</span> : null}
        </span>
      </button>
    </li>
  );
}
const Typed = () => <Badge variant="outline" className="ml-1.5 rounded px-1.5 font-normal text-muted-foreground">手入力</Badge>;
/** 上の分類・大分類と、太い名前。 */
function Named({ i }: { i: Item }) {
  return <>{i.kind ? <span className="text-muted-foreground">{m.shown(i.kind)}{i.type === "class" ? " › " : " "}</span> : null}<b className="font-semibold">{i.name}</b></>;
}

// ---- 右の欄 --------------------------------------------------------------------------------------------------

function Pane({ r }: { r: n.Row<Item | Kept> | undefined }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = 0; }, [r?.key]);
  const half = st.half.value;
  return (
    <section ref={box} aria-label="項目の内容" className="@container min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="flex max-w-3xl flex-col gap-5 px-6 pt-4 pb-16">
        {half ? <Halfway h={half} wait="続きを終えるか元に戻すまで、ほかの統合は不可" /> : null}
        {r ? <One r={r} /> : nw.side.value === "news" && !nw.rows.value.length ? <Note className="py-6 text-sm">分類・活動・個体が新しく増えると、ここに出る</Note> : null}
      </div>
    </section>
  );
}

function One({ r }: { r: n.Row<Item | Kept> }) {
  const { i, t, alike } = r;
  const kept = "how" in i ? i : null;
  const besides = nw.besides(r);
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="text-lg break-words">{i.type === "word" ? <><span className="text-base text-muted-foreground">{i.kind}の活動 </span><b className="font-semibold">{i.name}</b></> : <Named i={i} />}</h2>
        <p className="text-sm text-muted-foreground">{n.TYPE_WORD[i.type]}{i.typed ? "（手入力）" : ""}　{n.addedWord(i, m.when(i.at, Date.now()))}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {kept ? <Button variant="outline" disabled={st.busy.value} onClick={() => void nw.back([i])}><Undo2Icon />未確認に戻す</Button>
          : <Button id="btnKeep" disabled={st.busy.value} onClick={() => void nw.keep([i])}><CheckIcon />このまま</Button>}
        <span className="text-sm text-muted-foreground">{kept ? `確認済み（${n.HOW_WORD[kept.how]}）　${m.when(kept.decidedAt, Date.now())}　${kept.decidedBy}` : `${i.type === "word" ? "言葉" : "名前"}を残して、次の項目へ`}</span>
      </div>
      <Used r={r} />
      {t ? (
        <>
          <Others r={r} title="似た名前" list={alike.map((a) => ({ t: a.n, why: a.why }))} full />
          <Others r={r} title={n.besidesWord(i)} list={besides.map((x) => ({ t: x, why: "" }))} />
        </>
      ) : <Loading i={i} />}
    </>
  );
}
/** 今の一覧（活動・個体）をまだ読んでいない・読めなかった。 */
function Loading({ i }: { i: Item }) {
  const list = i.type === "word" ? ms.wordList : i.type === "member" ? ms.memberList : null;
  if (!list || list.value.value) return <Note>今の一覧になし（ほかの人が変更した可能性。「更新」で取得し直す）</Note>;
  return list.error.value ? <Problem>一覧の取得に失敗: {list.error.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={list.again}>もう一度</Button></Problem> : <Spinner />;
}

/** 使われ方: 件数・使っている人・下の分類・個体・別名と、活動・個体の最近の記録。 */
function Used({ r: { key, i, t } }: { r: n.Row }) {
  const v = nw.abouts.value.get(key);
  const about = typeof v === "object" ? v : null;
  const below = i.type === "class" ? (t as m.Node | undefined)?.below ?? [] : [];
  const members = i.type === "class" && t ? nw.membersIn(t as m.Node) : 0;
  const where = i.type === "word" ? (t as m.Word | undefined)?.where ?? [] : [];
  const some = (names: readonly string[]): string => names.slice(0, 3).join("・") + (names.length > 3 ? `・ほか ${names.length - 3}` : "");
  return (
    <>
      <dl aria-label="使われ方" className="grid grid-cols-1 gap-x-8 @lg:grid-cols-2">
        <Fact label="観測記録">{t ? `${m.count(t.rows)} 件` : ""}</Fact>
        <Fact label="使っている人" title={about && about.people.length > 3 ? n.peopleWord(about.people, Infinity) : undefined}>{about ? n.peopleWord(about.people) || "なし" : typeof v === "string" ? "" : <Spinner className="size-4" />}</Fact>
        {below.length ? <Fact label="下の分類" title={below.map((b) => b.name).join("\n")}>{some(below.map((b) => b.name))}</Fact> : null}
        {members ? <Fact label="個体">{m.count(members)}</Fact> : null}
        {where.length ? <Fact label="使う分類" title={where.map(m.shown).join("\n")}>{some(where.map(m.leafOf))}</Fact> : null}
        {t?.aliases.length ? <Fact label="別名">{some(t.aliases)}</Fact> : null}
      </dl>
      {typeof v === "string" ? <Problem>使われ方の取得に失敗: {v}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={nw.lookAgain}>もう一度</Button></Problem> : null}
      {about?.latest.length ? (
        <Part title="最近の記録">
          <table className="w-full text-sm">
            <tbody>
              {about.latest.map((l, at) => (
                <tr key={at} className="border-b">
                  <td className="py-1.5 pr-2 break-words" title={m.shown(l.kind)}>{m.leafOf(l.kind)}{i.type === "member" && l.activity ? <span className="ml-2 text-muted-foreground">{l.activity}</span> : null}</td>
                  <td className="px-2 py-1.5 break-words text-muted-foreground">{l.place}</td>
                  <td className="py-1.5 pl-2 text-right text-muted-foreground tabular-nums">{lastDay(l.at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Part>
      ) : null}
    </>
  );
}

/** 統合する先になる、今あるもの。full: 上の分類から出す（同じ段のほかのものは、名前だけ）。 */
function Others({ r, title, list, full }: { r: n.Row; title: string; list: { t: m.Thing; why: string }[]; full?: boolean }) {
  const [most, setMost] = useState(BESIDES);
  useEffect(() => setMost(BESIDES), [r.key]);
  const locked = Boolean(st.half.value) || st.busy.value;
  let head: ReactNode = null;
  if (!list.length) head = <span className="ml-2 font-normal text-muted-foreground">なし</span>;
  else if (!full) head = <span className="ml-2 font-normal text-muted-foreground tabular-nums">{m.count(list.length)}</span>;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold">{title}{head}</h3>
      {list.length ? (
        <ul>
          {list.slice(0, most).map(({ t, why }) => (
            <li key={t.id} className="flex items-center gap-3 border-b py-1 text-sm">
              <span className="min-w-0 flex-1 break-words">{full ? <Whole t={t} /> : t.name}{why ? <span className="ml-1.5 text-xs text-muted-foreground">{why}</span> : null}</span>
              <span className="shrink-0 text-right text-muted-foreground tabular-nums">{m.count(t.rows)} 件</span>
              <span className="w-12 shrink-0 text-right text-muted-foreground tabular-nums" title="最後の記録の撮像日時">{lastDay(t.last)}</span>
              <Button variant="outline" size="xs" disabled={locked} aria-label={`${t.say} に統合`} title={`「${r.i.name}」を「${t.name}」に統合（件数を確かめてから）`} onClick={() => nw.mergeInto(r, t)}>統合…</Button>
            </li>
          ))}
        </ul>
      ) : null}
      {list.length > most ? <Button variant="ghost" size="sm" className="self-start" onClick={() => setMost(most + FIRST)}>ほか {m.count(list.length - most)} 件を表示</Button> : null}
    </section>
  );
}
/** 名前だけを太く（「船舶 › 貨物船」「第二丸（船舶 › 貨物船）」）。 */
function Whole({ t }: { t: m.Thing }) {
  const [before, after] = m.aroundName(t);
  return <><span className="text-muted-foreground">{before}</span><b className="font-semibold">{t.name}</b><span className="text-xs text-muted-foreground">{after}</span></>;
}
