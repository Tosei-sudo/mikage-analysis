// 左の欄: 種類・分類の木・手入れ（自分の下書き・承認待ち・見直しの時期・記事のない分類・しまった記事）。数は、選ぶと出る記事の数。
import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import * as m from "./model";
import * as st from "./state";

const ITEM = "flex w-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent";
function Pick({ on, label, count, title, dim, onClick, hot }: { on: boolean; label: string; count?: number; title?: string; dim?: boolean; onClick: () => void; hot?: boolean }) {
  return (
    <button type="button" aria-current={on || undefined} title={title} onClick={onClick} className={cn(ITEM, on && "bg-accent font-semibold text-primary", dim && !on && "text-muted-foreground")}>
      <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
      {count === undefined ? null : hot && count ? <span className="rounded-full bg-destructive px-1.5 text-[11px] leading-4 font-bold text-white tabular-nums">{count}</span> : <span className="text-xs text-muted-foreground tabular-nums">{count || ""}</span>}
    </button>
  );
}

function Branch({ node, depth, open, flip }: { node: m.Node; depth: number; open: ReadonlySet<string>; flip: (key: string, on?: boolean) => void }) {
  const w = st.where.value;
  const count = st.counts.value.classes.get(node.key) ?? 0;
  const shown = open.has(node.key);
  const Icon = shown ? ChevronDownIcon : ChevronRightIcon;
  return (
    <li>
      <div className="flex items-center" style={{ paddingLeft: `${depth * 0.85}rem` }}>
        {node.below.length
          ? <button type="button" aria-expanded={shown} aria-label={`${node.name} の下の分類`} className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent" onClick={() => flip(node.key)}><Icon className="size-3.5" /></button>
          : <span className="w-5 shrink-0" />}
        <Pick on={w.at === node.key} label={node.name} count={count} dim={!count} title={[node.path.join(" › "), node.aliases.length ? `別名: ${node.aliases.join("・")}` : ""].filter(Boolean).join("\n")}
          onClick={() => { st.choose({ at: w.at === node.key ? "" : node.key }); if (w.at !== node.key) flip(node.key, true); }} />
      </div>
      {shown && node.below.length ? <ul>{node.below.map((n) => <Branch key={n.key} node={n} depth={depth + 1} open={open} flip={flip} />)}</ul> : null}
    </li>
  );
}

const HEAD = "px-2 pt-3 pb-1 text-xs font-semibold text-muted-foreground first:pt-0";
export function Side() {
  const w = st.where.value;
  const n = st.counts.value;
  const all = st.care.value;
  const { mine, waiting } = st.shelf.value;
  const tree = st.tree.value;
  // はじめは、記事のある大分類を 1 つ開いておく
  const [open, setOpen] = useState<ReadonlySet<string> | null>(null);
  const shown = open ?? new Set(tree.roots.filter((r) => all.classes.has(r.key)).slice(0, 1).map((r) => r.key));
  const flip = (key: string, on = !shown.has(key)) => { const next = new Set(shown); if (on) next.add(key); else next.delete(key); setOpen(next); };
  const care = (which: m.Care, label: string, count: number | undefined, title: string, hot = false) => <Pick on={w.care === which} label={label} count={count} title={title} hot={hot} onClick={() => st.choose({ care: w.care === which ? "" : which })} />;
  return (
    <nav aria-label="記事の絞り込み" className="w-[clamp(12rem,16vw,16rem)] shrink-0 overflow-y-auto border-r bg-page px-2 py-3">
      <h2 className={HEAD}>種類</h2>
      <Pick on={!w.care && !w.kind && !w.at} label="すべて" count={n.all} onClick={() => st.choose({ kind: "", at: "" })} />
      {(st.home.value?.kinds ?? []).map((k) => <Pick key={k.id} on={w.kind === k.id} label={k.name} title={k.about} count={n.kinds[k.id] ?? 0} onClick={() => st.choose({ kind: w.kind === k.id ? "" : k.id })} />)}
      <h2 className={HEAD}>分類</h2>
      {tree.roots.length ? <ul aria-label="分類">{tree.roots.map((r) => <Branch key={r.key} node={r} depth={0} open={shown} flip={flip} />)}</ul> : <p className="px-2 text-xs text-muted-foreground">分類なし</p>}
      <h2 className={HEAD}>手入れ</h2>
      {care("mine", "自分の下書き", mine.length, "入力途中・承認待ち・差し戻しの、自分の版", mine.some((r) => r.state === "RETURNED"))}
      {st.home.value?.manager || waiting.length ? care("waiting", "承認待ち", waiting.length, "自分が承認する版", true) : null}
      {care("review", "見直しの時期", all.review, "設定した見直しの時期を過ぎた記事")}
      {care("uncovered", "記事のない分類", st.uncovered.value?.classes.length, "直近 1 年の観測記録が多く、見分け方の記事がない分類")}
      {all.archived || w.care === "archived" ? care("archived", "保管した記事", all.archived, "一覧と記録フォームで非表示の記事") : null}
    </nav>
  );
}
