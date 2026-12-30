// 「分類の統合」: 左に分類の表（統合するものをすべてチェック）か似た名前の組、右に残す分類・件数・選ぶもの（MergePane.tsx）。
import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { shortDay } from "../tickets/model";
import { MergePane } from "./MergePane";
import * as m from "./model";
import type { Group } from "./similar";
import * as st from "./state";

/** はじめに出す行・組の数。 */
const FIRST = 300;

export function MergePage() {
  const h = st.home.value!;
  const similar = st.tab.value === "similar";
  return (
    <>
      <section aria-label="分類の一覧" className="flex w-[clamp(22rem,38vw,34rem)] shrink-0 flex-col border-r bg-background">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <div className="relative min-w-0 flex-1">
            <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
            <Input type="text" role="searchbox" aria-label="分類の検索" placeholder="分類の名前・別名で検索" className="px-8" value={st.query.value}
              onChange={(e) => { st.query.value = e.target.value; }} onKeyDown={(e) => { if (e.key === "Escape" && st.query.peek()) { e.stopPropagation(); st.query.value = ""; } }} />
            {st.query.value ? <button type="button" aria-label="検索を消す" className="absolute top-2 right-2 text-muted-foreground hover:text-foreground" onClick={() => { st.query.value = ""; }}><XIcon className="size-4" /></button> : null}
          </div>
          <Tabs value={st.tab.value} onValueChange={(v) => { st.tab.value = v as "classes" | "similar"; }}>
            <TabsList aria-label="並べるもの">
              <TabsTrigger value="classes">分類</TabsTrigger>
              <TabsTrigger value="similar">似た名前の組 {st.groups.value.length}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        {h.why ? <Notice tone="warn" className="m-2">記録の件数なし: {h.why}</Notice> : null}
        {similar ? <SimilarList /> : <ClassList />}
      </section>
      <MergePane />
    </>
  );
}

const lastDay = (ms: number | null): string => (ms === null ? "" : shortDay(ms, Date.now()));

function ClassList() {
  const [most, setMost] = useState(FIRST);
  const q = st.query.value.trim();
  const lines = m.linesOf(st.tree.value, st.open.value, q);
  if (!lines.length) return <Note className="p-6 text-center">{q ? `「${q}」に当たる分類なし` : "分類なし"}</Note>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <table className="w-full text-sm">
        <thead className="sticky top-0 z-10 bg-background text-xs text-muted-foreground shadow-[0_1px_0_var(--border)]">
          <tr>
            <th className="px-3 py-2 text-left font-semibold">分類（統合するものをすべてチェック）</th>
            <th className="px-2 py-2 text-right font-semibold" title="下の分類も合わせた観測記録の数">記録</th>
            <th className="py-2 pr-3 pl-2 text-right font-semibold whitespace-nowrap" title="最後の記録の撮像日時">最後の記録</th>
          </tr>
        </thead>
        <tbody>{lines.slice(0, most).map((l) => <ClassLine key={l.n.row.id} l={l} q={q} />)}</tbody>
      </table>
      {lines.length > most ? <Button variant="ghost" size="sm" className="m-2" onClick={() => setMost(most + FIRST)}>ほか {m.count(lines.length - most)} 件を表示</Button> : null}
    </div>
  );
}
function ClassLine({ l: { n, depth, alias }, q }: { l: m.Line; q: string }) {
  const on = st.checked.value.includes(n.row.id);
  const open = Boolean(q) || st.open.value.has(n.row.id);
  const Icon = open ? ChevronDownIcon : ChevronRightIcon;
  const hit = q && m.isHit(q, { n, depth, alias });
  return (
    <tr className={cn("manageClass border-b hover:bg-accent/50", on && "bg-accent")} aria-selected={on}>
      <td className="px-3 py-1.5" style={{ paddingLeft: `${0.75 + depth * 1.35}rem` }}>
        <div className="flex items-center gap-1">
          <Checkbox id={`class-${n.row.id}`} aria-label={m.shown(n.key)} checked={on} disabled={Boolean(st.half.value)} onCheckedChange={(v) => st.check(n.row.id, v === true)} />
          {n.below.length && !q
            ? <button type="button" aria-expanded={open} aria-label={`${n.name} の下の分類`} className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent" onClick={() => st.flip(n.row.id)}><Icon className="size-3.5" /></button>
            : <span className="w-5 shrink-0" />}
          <label htmlFor={`class-${n.row.id}`} className={cn("min-w-0 flex-1 cursor-pointer break-words", hit && "font-semibold", q && !hit && "text-muted-foreground")}
            title={n.row.aliases.length ? `別名: ${n.row.aliases.join("・")}` : undefined}>
            {n.name}{alias ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">別名「{alias}」</span> : null}
          </label>
        </div>
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums">{m.count(n.row.below)}</td>
      <td className="py-1.5 pr-3 pl-2 text-right text-muted-foreground tabular-nums">{lastDay(n.row.last)}</td>
    </tr>
  );
}

function SimilarList() {
  const [most, setMost] = useState(FIRST);
  const q = st.query.value.trim();
  const hits = new Set(q ? m.linesOf(st.tree.value, new Set(), q).filter((l) => m.isHit(q, l)).map((l) => l.n) : []);
  const list = q ? st.groups.value.filter((g) => [g.lead, ...g.list.map((x) => x.n)].some((n) => hits.has(n))) : st.groups.value;
  if (!list.length) return <Note className="p-6 text-center">{q ? `「${q}」に当たる組なし` : "似た名前の分類なし"}</Note>;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Note className="border-b px-3 py-2">書き方のちがい・近い名前・同じ別名の分類。意味が同じで字のちがう名前は、「分類」でチェック</Note>
      <ul aria-label="似た名前の組">{list.slice(0, most).map((g) => <SimilarRow key={g.lead.row.id} g={g} />)}</ul>
      {list.length > most ? <Button variant="ghost" size="sm" className="m-2" onClick={() => setMost(most + FIRST)}>ほか {m.count(list.length - most)} 組を表示</Button> : null}
    </div>
  );
}
function SimilarRow({ g }: { g: Group }) {
  const ids = [g.lead, ...g.list.map((x) => x.n)].map((n) => n.row.id);
  const on = ids.length === st.checked.value.length && ids.every((id) => st.checked.value.includes(id));
  const above = (n: m.Node): string => (n.above ? `${m.shown(n.above.key)} › ` : "");
  return (
    <li className="border-b">
      <button type="button" aria-current={on || undefined} disabled={Boolean(st.half.value)} title="この組をチェックして、右に件数を表示" onClick={() => { st.checkOnly(ids); st.writeHash(); }}
        className={cn("manageGroup flex w-full flex-col gap-0.5 px-3 py-2 text-left text-sm hover:bg-accent/50 focus-visible:-outline-offset-2 disabled:opacity-60", on && "bg-accent")}>
        {[{ n: g.lead, why: "" }, ...g.list].map(({ n, why }) => (
          <span key={n.row.id} className="flex w-full items-baseline gap-2">
            <span className="min-w-0 flex-1 break-words"><span className="text-xs text-muted-foreground">{above(n)}</span><b className="font-semibold">{n.name}</b>{why ? <span className="ml-1.5 text-xs text-muted-foreground">{why}</span> : null}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{m.count(n.row.below)} 件</span>
          </span>
        ))}
      </button>
    </li>
  );
}
