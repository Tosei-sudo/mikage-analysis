// 真ん中の一覧: 選んだ所の記事（検索では当たった行つき）、自分の下書き、承認待ち、記事のない分類。
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { PencilLineIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Note, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import { LevelMark } from "../app/LevelBand";
import { shortDay, shortTime } from "../tickets/model";
import type { Kind, Link, Revision } from "./api";
import { levelOf } from "./levels";
import * as m from "./model";
import { KindBadge, Marked } from "./parts";
import * as st from "./state";
import { startNew } from "./writing";

const FIRST = 150;

/** 上下のキーで、となりの行へ。 */
function step(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button.knowledgeRow")];
  const next = rows[rows.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

function Row({ id, title, kind, links, level, right, line }: { id: string; title: ReactNode; kind: Kind; links: Link[]; level: string; right: ReactNode; line?: ReactNode }) {
  const on = st.opened.value === id;
  return (
    <button type="button" aria-current={on || undefined} onClick={() => void st.openArticle(id)} className={cn("knowledgeRow block w-full border-b px-3 py-2.5 text-left hover:bg-accent/50 focus-visible:-outline-offset-2", on && "bg-accent")}>
      <span className="line-clamp-2 text-sm font-semibold break-words">{title}</span>
      <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
        <KindBadge kind={kind} />
        <LevelMark level={level ? levelOf({ level }) : null} />
        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{m.aboutWord(links)}</span>
        <span className="shrink-0">{right}</span>
      </span>
      {line ? <span className="mt-1 line-clamp-2 text-xs break-words text-muted-foreground">{line}</span> : null}
    </button>
  );
}

function Articles() {
  const list = st.hits.value;
  const words = st.words.value;
  const now = st.shelf.value.now;
  const [most, setMost] = useState(FIRST);
  const w = st.where.value;
  if (!list.length) return <Empty />;
  return (
    <>
      {list.slice(0, most).map(({ a, line }) => (
        <Row key={a.id} id={a.id} kind={a.kind} links={a.links} level={a.level} title={<Marked text={a.title} words={words} />}
          right={m.isDue(a, now) ? <span className="font-semibold text-warning" title={`見直しの時期: ${shortDay(a.reviewAt!, now)}`}>見直しの時期</span> : a.at === null ? "" : shortDay(a.at, now)}
          line={line ? <Marked text={m.around(line, words)} words={words} /> : null} />
      ))}
      {list.length > most ? <Button variant="ghost" size="sm" className="m-2" onClick={() => setMost(most + FIRST)}>ほか {list.length - most} 件を表示</Button> : null}
      {words.length && !w.care && (w.kind || w.at) ? <Elsewhere here={list.length} /> : null}
    </>
  );
}
/** 絞ったまま検索しているとき、ほかの所にも当たりがあれば知らせる。 */
function Elsewhere({ here }: { here: number }) {
  const all = m.countsOf(st.found.value.map((h) => h.a), m.EVERYWHERE, 0).all;
  return all > here ? <Button variant="ghost" size="sm" className="m-2" onClick={() => st.choose({ kind: "", at: "" })}>絞り込みを解除すると、ほか {all - here} 件</Button> : null;
}
function Empty() {
  const w = st.where.value;
  const q = st.query.value.trim();
  const node = st.tree.value.by.get(w.at);
  const text = w.care === "review" ? "見直しの時期の記事なし" : w.care === "archived" ? "保管した記事なし" : q ? `「${q}」に該当する記事なし` : "記事なし";
  return (
    <div className="flex flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
      {text}
      {w.care ? null : <Button variant="outline" size="sm" onClick={() => startNew({ ...(w.kind ? { kind: w.kind } : {}), links: linkOf(node) })}><PencilLineIcon />{node ? `「${node.name}」の記事を作成` : "記事を作成"}</Button>}
      {q && (w.kind || w.at) ? <Elsewhere here={0} /> : null}
    </div>
  );
}
/** 分類の段 → 記事のつながり（ID のない段は、なし）。 */
export const linkOf = (node: m.Node | undefined): Link[] => (node?.id ? [{ kind: "CLASS", id: node.id, name: node.key }] : []);

function Versions({ list, mine }: { list: Revision[]; mine: boolean }) {
  const now = st.shelf.value.now;
  if (!list.length) return <p className="p-6 text-center text-sm text-muted-foreground">{mine ? "下書きなし" : "承認待ちなし"}</p>;
  return [...list].sort(m.newest).map((r) => (
    <Row key={r.id} id={r.article} kind={r.kind} links={r.links} level={r.level} title={r.title || <span className="text-muted-foreground">（題名なし）</span>}
      right={<>{mine ? <b className={cn("mr-2 font-semibold", r.state === "RETURNED" && "text-destructive")}>{m.STATE_WORD[r.state]}</b> : <span className="mr-2">{st.nameOf(r.by)}</span>}{r.at === null ? "" : shortTime(r.at, now)}</>}
      line={r.state === "RETURNED" ? `理由: ${r.decidedNote}` : r.note} />
  ));
}

function Uncovered() {
  const v = st.uncovered.value;
  if (!v) return st.uncoveredError.value ? <Problem className="p-4">{st.uncoveredError.value}</Problem> : <Spinner className="m-6" />;
  return (
    <>
      <Note className="border-b px-3 py-2">直近 {v.days} 日の観測記録が多い順。見分け方の記事がない分類</Note>
      {v.classes.map((c) => (
        <div key={c.id} className="flex items-center gap-2 border-b px-3 py-2 text-sm">
          <div className="min-w-0 flex-1">
            <div className="font-semibold break-words">{c.path.at(-1)}</div>
            <div className="text-xs text-muted-foreground">{c.path.length > 1 ? `${c.path.slice(0, -1).join(" › ")}・` : ""}記録 {c.count} 件{c.above ? "・上の分類に記事あり" : ""}</div>
          </div>
          <Button variant="outline" size="sm" onClick={() => startNew({ kind: "IDENTIFY", links: linkOf(st.tree.value.ids.get(c.id.toUpperCase())) })}><PencilLineIcon />作成</Button>
        </div>
      ))}
      {v.classes.length ? null : <p className="p-6 text-center text-sm text-muted-foreground">記事のない分類なし</p>}
    </>
  );
}

export function List() {
  const w = st.where.value;
  const { mine, waiting } = st.shelf.value;
  return (
    <section aria-label="記事の一覧" className="w-[clamp(17rem,25vw,25rem)] shrink-0 overflow-y-auto border-r bg-background" onKeyDown={step}>
      {w.care === "mine" ? <Versions list={mine} mine /> : w.care === "waiting" ? <Versions list={waiting} mine={false} /> : w.care === "uncovered" ? <Uncovered /> : <Articles key={`${w.kind}|${w.at}|${w.care}`} />}
    </section>
  );
}
