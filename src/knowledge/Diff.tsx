// 2 つの版の違い: 題名・種類・分類などの変わったものと、本文の変わった行（変わらない所は省く）。
import { Fragment, useMemo } from "react";
import { cn } from "@/lib/utils";
import type { Content } from "./api";
import { type Part, type Row, partsOf, rowsOf } from "./diff";
import { leveled, levelOf } from "./levels";
import { blocksOf } from "./markdown";
import * as m from "./model";
import { kindName } from "./parts";

export type Compared = Content & { body?: string };

function Parts({ parts }: { parts: Part[] }) {
  return parts.map((p, i) => (p.how === "same" ? <Fragment key={i}>{p.text}</Fragment>
    : p.how === "add" ? <ins key={i} className="rounded-[2px] bg-success/20 no-underline">{p.text}</ins>
      : <del key={i} className="rounded-[2px] bg-destructive/15 text-muted-foreground">{p.text}</del>));
}

/** 題名などの、変わったもの。 */
function facts(a: Compared, b: Compared): [string, Part[]][] {
  const links = (c: Compared) => c.links.map((x) => m.lastOf(x.name)).join("・") || "なし";
  const values = (c: Compared): [string, string][] => [
    ["題名", c.title], ["種類", kindName(c.kind)], ["分類", links(c)], ["ひと目で", c.summary], ["見直しの時期", m.monthsWord(c.reviewMonths)],
    ...(leveled.value ? [["機密区分", levelOf(c)?.name ?? "なし"] as [string, string]] : []),
  ];
  const after = values(b);
  return values(a).flatMap(([name, was], i) => (was === after[i][1] ? [] : [[name, partsOf(was, after[i][1])] as [string, Part[]]]));
}

const LOOK: Record<Row["how"], string> = { same: "", add: "border-l-success bg-success/5", del: "border-l-destructive bg-destructive/5", change: "border-l-warning bg-warning/5", skip: "" };
const SIGN: Record<Row["how"], string> = { same: "", add: "追加", del: "削除", change: "変更", skip: "" };

/** before → after の違い。 */
export function Diff({ before, after }: { before: Compared; after: Compared }) {
  const rows = useMemo(() => rowsOf(blocksOf(before.body ?? ""), blocksOf(after.body ?? "")), [before.body, after.body]);
  const list = facts(before, after);
  const body = rows.some((r) => r.how !== "same" && r.how !== "skip");
  if (!list.length && !body) return <p className="py-3 text-sm text-muted-foreground">違いなし</p>;
  return (
    <div className="knowledgeDiff flex flex-col gap-3 text-sm">
      {list.length ? (
        <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-md border px-3 py-2">
          {list.map(([name, parts]) => <Fragment key={name}><dt className="text-xs leading-5 text-muted-foreground">{name}</dt><dd className="break-words"><Parts parts={parts} /></dd></Fragment>)}
        </dl>
      ) : null}
      {body ? (
        <div role="list" aria-label="本文の違い" className="overflow-hidden rounded-md border">
          {rows.map((r, i) => (r.how === "skip"
            ? <div key={i} role="listitem" className="border-y border-dashed bg-muted/40 px-3 py-0.5 text-center text-xs text-muted-foreground first:border-t-0 last:border-b-0">変更なしの {r.count} 行</div>
            : (
              <div key={i} role="listitem" data-how={r.how} className={cn("flex gap-2 border-l-4 border-l-transparent px-3 py-1", LOOK[r.how])} style={{ paddingLeft: `${0.75 + r.line.indent * 1.25}rem` }}>
                <span className={cn("min-w-0 flex-1 break-words", r.line.kind === "heading" && "font-bold")}>{r.line.kind === "figure" ? "写真: " : ""}<Parts parts={r.parts} /></span>
                <span className="shrink-0 text-xs leading-5 text-muted-foreground">{SIGN[r.how]}</span>
              </div>
            )))}
        </div>
      ) : null}
    </div>
  );
}
