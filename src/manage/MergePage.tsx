// 「分類の統合」「活動の統合」「個体の統合」: 左に表（統合するものをすべてチェック）か似た名前の組、右に残すもの・件数・選ぶもの（MergePane.tsx）。
import { type ReactNode, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Note, Notice, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import { shortDay } from "../tickets/model";
import type { Merge } from "./merge";
import { MergePane } from "./MergePane";
import * as ms from "./merges";
import * as m from "./model";
import type { Group } from "./similar";
import * as st from "./state";

/** はじめに出す行・組の数。 */
const FIRST = 300;

/** 左の一覧の枠: 検索の欄、「分類」「似た名前の組」の切り替え、その下に表。 */
function Page({ x, hint, why, above, children }: { x: Merge; hint: string; why: string; above?: ReactNode; children: ReactNode }) {
  const { noun, groups } = x.spec;
  const q = x.query.value;
  return (
    <>
      <section aria-label={`${noun}の一覧`} className="flex w-[clamp(22rem,38vw,34rem)] shrink-0 flex-col border-r bg-background">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
            <Input type="text" role="searchbox" aria-label={`${noun}の検索`} placeholder={hint} className="px-8" value={q}
              onChange={(e) => { x.query.value = e.target.value; }} onKeyDown={(e) => { if (e.key === "Escape" && q) { e.stopPropagation(); x.query.value = ""; } }} />
            {q ? <button type="button" aria-label="検索を消す" className="absolute top-2 right-2 text-muted-foreground hover:text-foreground" onClick={() => { x.query.value = ""; }}><XIcon className="size-4" /></button> : null}
          </div>
          <Tabs value={x.tab.value} onValueChange={(v) => { x.tab.value = v as "all" | "similar"; }}>
            <TabsList aria-label="並べるもの">
              <TabsTrigger value="all">{noun}</TabsTrigger>
              <TabsTrigger value="similar">似た名前の組 {groups.value.length}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        {above}
        {why ? <Notice tone="warn" className="m-2">記録の件数なし: {why}</Notice> : null}
        {children}
      </section>
      <MergePane x={x} />
    </>
  );
}

export function ClassPage() {
  const x = ms.classes;
  return <Page x={x} hint="分類の名前・別名で検索" why={st.home.value!.why}>{x.tab.value === "similar" ? <SimilarList x={x} pick={ms.checkClasses} /> : <ClassList />}</Page>;
}

export function ActivityPage() {
  const x = ms.activities;
  const { value, error, again } = ms.wordList;
  const range = (
    <label className="flex items-center gap-2 border-b px-3 py-1.5 text-sm">
      <span className="text-xs text-muted-foreground">範囲</span>
      <NativeSelect aria-label="範囲" size="sm" value={ms.range.value} onChange={(e) => ms.setRange(e.target.value)}>
        <NativeSelectOption value="">すべての大分類</NativeSelectOption>
        {ms.ranges.value.map((r) => <NativeSelectOption key={r} value={r}>{r}</NativeSelectOption>)}
      </NativeSelect>
      <span className="text-xs text-muted-foreground">この範囲の言葉だけを書き換え</span>
    </label>
  );
  return (
    <Page x={x} hint="活動の言葉・分類で検索" why={value.value?.why ?? ""} above={range}>
      {!value.value ? <Waiting error={error.value} again={again} /> : x.tab.value === "similar" ? <SimilarList x={x} />
        : <Rows x={x} list={m.foundIn(ms.wordRows.value, x.query.value, (w) => w.where.join("\n"))} head="使う分類" cell={(w) => <Where w={w} />} />}
    </Page>
  );
}
/** 活動の言葉を使う分類（多ければ数だけ。題に全部）。 */
function Where({ w }: { w: m.Word }) {
  const title = w.where.map(m.shown).join("\n");
  return <span title={title}>{w.where.length > 2 ? `${m.leafOf(w.where[0])} ほか ${w.where.length - 1}` : w.where.map(m.leafOf).join("・")}{w.settings ? `${w.where.length ? "・" : ""}設定ファイル` : ""}{!w.where.length && !w.settings ? "手入力のみ" : ""}</span>;
}

export function IndividualPage() {
  const x = ms.individuals;
  const { value, error, again } = ms.memberList;
  return (
    <Page x={x} hint="個体の名前・別名・分類で検索" why={value.value?.why ?? ""}>
      {!value.value ? <Waiting error={error.value} again={again} /> : x.tab.value === "similar" ? <SimilarList x={x} />
        : <Rows x={x} list={m.foundIn(ms.memberRows.value, x.query.value, (t) => t.kind)} head="分類" cell={(t) => <span title={m.shown(t.kind)}>{m.leafOf(t.kind)}</span>} />}
    </Page>
  );
}

function Waiting({ error, again }: { error: string; again: () => void }) {
  return error ? <Problem className="p-4">一覧の取得に失敗: {error}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={again}>もう一度</Button></Problem> : <div className="p-6 text-center"><Spinner className="mx-auto" /></div>;
}

const lastDay = (ms: number | null): string => (ms === null ? "" : shortDay(ms, Date.now()));

const HEAD = "py-2 font-semibold whitespace-nowrap";
/** 表の見出しと行（多いときは、はじめの分だけ）。 */
function Sheet({ x, head, count, children }: { x: Merge; head?: string; count: number; children: (most: number) => ReactNode }) {
  const [most, setMost] = useState(FIRST);
  const { noun } = x.spec;
  const q = x.query.value.trim();
  if (!count) return <Note className="p-6 text-center">{q ? `「${q}」に当たる${noun}なし` : `${noun}なし`}</Note>;
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-background text-xs text-muted-foreground shadow-[0_1px_0_var(--border)]">
          <tr>
            <th className={cn(HEAD, "px-3 text-left")}>{noun}<span className={cn(head && "@max-lg:hidden")}>（統合するものをすべてチェック）</span></th>
            {head ? <th className={cn(HEAD, "px-2 text-left")}>{head}</th> : null}
            <th className={cn(HEAD, "px-2 text-right")} title={noun === "分類" ? "下の分類も合わせた観測記録の数" : "観測記録の数"}>記録</th>
            <th className={cn(HEAD, "pr-3 pl-2 text-right")} title="最後の記録の撮像日時">最後の記録</th>
          </tr>
        </thead>
        <tbody>{children(most)}</tbody>
      </table>
      {count > most ? <Button variant="ghost" size="sm" className="m-2" onClick={() => setMost(most + FIRST)}>ほか {m.count(count - most)} 件を表示</Button> : null}
    </div>
  );
}
/** 1 行。turn: 段の開け閉め、cell: 記録の前の列。 */
function Line({ x, t, alias, depth = 0, turn, look, cell }: { x: Merge; t: m.Thing; alias: string; depth?: number; turn?: ReactNode; look?: string; cell?: ReactNode }) {
  const on = x.checked.value.includes(t.id);
  return (
    <tr className={cn("manageRow border-b hover:bg-accent/50", on && "bg-accent")} aria-selected={on}>
      <td className="px-3 py-1.5" style={{ paddingLeft: `${0.75 + depth * 1.35}rem` }}>
        <div className="flex items-center gap-1">
          <Checkbox id={`pick-${t.id}`} aria-label={t.say} checked={on} disabled={Boolean(st.half.value)} onCheckedChange={(v) => x.check(t.id, v === true)} />
          {turn ?? <span className="w-1 shrink-0" />}
          <label htmlFor={`pick-${t.id}`} className={cn("min-w-0 flex-1 cursor-pointer break-words", look)} title={t.aliases.length ? `別名: ${t.aliases.join("・")}` : undefined}>
            {t.name}{alias ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">別名「{alias}」</span> : null}
          </label>
        </div>
      </td>
      {cell === undefined ? null : <td className="max-w-40 overflow-hidden px-2 @max-lg:max-w-28 py-1.5 text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{cell}</td>}
      <td className="px-2 py-1.5 text-right tabular-nums">{m.count(t.rows)}</td>
      <td className="py-1.5 pr-3 pl-2 text-right text-muted-foreground tabular-nums">{lastDay(t.last)}</td>
    </tr>
  );
}

function ClassList() {
  const x = ms.classes;
  const q = x.query.value.trim();
  const lines = m.linesOf(st.tree.value, ms.open.value, q);
  return (
    <Sheet x={x} count={lines.length}>
      {(most) => lines.slice(0, most).map((l) => {
        const open = ms.open.value.has(l.n.id);
        const Icon = open ? ChevronDownIcon : ChevronRightIcon;
        const hit = q && m.isHit(q, l);
        const turn = l.n.below.length && !q
          ? <button type="button" aria-expanded={open} aria-label={`${l.n.name} の下の分類`} className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent" onClick={() => ms.flip(l.n.id)}><Icon className="size-3.5" /></button>
          : <span className="w-5 shrink-0" />;
        return <Line key={l.n.id} x={x} t={l.n} alias={l.alias} depth={l.depth} turn={turn} look={cn(hit && "font-semibold", q && !hit && "text-muted-foreground")} />;
      })}
    </Sheet>
  );
}
function Rows<T extends m.Thing>({ x, list, head, cell }: { x: Merge; list: { t: T; alias: string }[]; head: string; cell: (t: T) => ReactNode }) {
  return <Sheet x={x} count={list.length} head={head}>{(most) => list.slice(0, most).map(({ t, alias }) => <Line key={t.id} x={x} t={t} alias={alias} cell={cell(t)} />)}</Sheet>;
}

const NOTE: Record<string, string> = {
  分類: "書き方のちがい・近い名前・同じ別名の分類。意味が同じで字のちがう名前は、「分類」でチェック",
  活動: "書き方のちがい・近い言葉。意味が同じで字のちがう言葉（「入航」と「入港」など）は、「活動」でチェック",
  個体: "同じ大分類で、名前か別名が同じ書き方の個体（全角・半角、大文字・小文字、空白のちがいは無視）",
};
function SimilarList({ x, pick }: { x: Merge; pick?: (ids: string[]) => void }) {
  const [most, setMost] = useState(FIRST);
  const { noun, groups } = x.spec;
  const q = x.query.value.trim();
  const list = q ? groups.value.filter((g) => m.foundIn([g.lead, ...g.list.map((a) => a.n)], q, (t) => t.say).length) : groups.value;
  if (!list.length) return <Note className="p-6 text-center">{q ? `「${q}」に当たる組なし` : `似た名前の${noun}なし`}</Note>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Note className="border-b px-3 py-2">{NOTE[noun]}</Note>
      <ul aria-label="似た名前の組">{list.slice(0, most).map((g) => <SimilarRow key={g.lead.id} x={x} g={g} pick={pick ?? x.checkOnly} />)}</ul>
      {list.length > most ? <Button variant="ghost" size="sm" className="m-2" onClick={() => setMost(most + FIRST)}>ほか {m.count(list.length - most)} 組を表示</Button> : null}
    </div>
  );
}
function SimilarRow({ x, g, pick }: { x: Merge; g: Group<m.Thing>; pick: (ids: string[]) => void }) {
  const ids = [g.lead, ...g.list.map((a) => a.n)].map((n) => n.id);
  const on = ids.length === x.checked.value.length && ids.every((id) => x.checked.value.includes(id));
  return (
    <li className="border-b">
      <button type="button" aria-current={on || undefined} disabled={Boolean(st.half.value)} title="この組をチェックして、右に件数を表示" onClick={() => { pick(ids); st.writeHash(); }}
        className={cn("manageGroup flex w-full flex-col gap-0.5 px-3 py-2 text-left text-sm hover:bg-accent/50 focus-visible:-outline-offset-2 disabled:opacity-60", on && "bg-accent")}>
        {[{ n: g.lead, why: "" }, ...g.list].map(({ n, why }) => {
          // 名前だけを太く（「船舶 › 貨物船」「第二丸（船舶 › 貨物船）」）
          const at = n.say.startsWith(n.name) ? 0 : n.say.length - n.name.length;
          return (
            <span key={n.id} className="flex w-full items-baseline gap-2">
              <span className="min-w-0 flex-1 break-words"><span className="text-xs text-muted-foreground">{n.say.slice(0, at)}</span><b className="font-semibold">{n.name}</b><span className="text-xs text-muted-foreground">{n.say.slice(at + n.name.length)}{why ? `　${why}` : ""}</span></span>
              <span className="shrink-0 text-muted-foreground tabular-nums">{m.count(n.rows)} 件</span>
            </span>
          );
        })}
      </button>
    </li>
  );
}
