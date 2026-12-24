// 「履歴」: 実行した SQL・SPARQL を新しい順に並べ、押すと入力欄へ戻す（▶ はそのまま実行）。
import { useState } from "react";
import { HistoryIcon, PinIcon, PlayIcon, SearchIcon, Trash2Icon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";
import { Key, Note } from "@/components/app";
import { clockText, dayText } from "../../core/zone";
import { stamp } from "../../work/store";
import { type HistoryItem, keyOf, titleOf } from "../../history/model";
import { items } from "./history";
import { pieces } from "./words";
import { sparqlPieces } from "./sparql-words";
import * as st from "./state";

const TOKEN: Record<string, string> = { kw: "font-semibold text-primary", fn: "text-(--s7)", str: "text-(--s6)", num: "text-(--s2)", comment: "italic text-muted-foreground", param: "font-semibold text-(--s5)", tbl: "font-semibold text-(--s3)" };

function Row({ x, names, pick, go }: { x: HistoryItem; names: Set<string>; pick: () => void; go: () => void }) {
  const title = titleOf(x.text);
  const body = (title ? x.text.replace(/^\s*(?:--|#).*\n?/, "") : x.text).trim();
  const vals = Object.entries(x.values).filter(([, v]) => v);
  const conds = Object.entries(x.conditions).filter(([, v]) => v);
  return (
    <li className="group flex items-start gap-2 border-b border-border/50 px-3 py-2 last:border-b-0 hover:bg-muted/60">
      <button type="button" className="min-w-0 flex-1 text-left focus-visible:outline-none" onClick={pick}>
        {title ? <div className="mb-0.5 truncate text-xs font-semibold">{title}</div> : null}
        <div className="line-clamp-2 font-mono text-xs break-all whitespace-pre-wrap">
          {(x.lang === "sparql" ? sparqlPieces(body) : pieces(body, names)).map(([k, v], i) => (TOKEN[k] ? <span key={i} className={TOKEN[k]}>{v}</span> : v))}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
          <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">{x.lang === "sparql" ? "SPARQL" : "SQL"}</Badge>
          <span>{x.pinned ? stamp(x.at) : clockText(x.at)}</span>
          {x.error ? <span className="truncate text-destructive">失敗: {x.error}</span> : <span>{(x.rows ?? 0).toLocaleString("ja-JP")} 行・{x.seconds.toFixed(1)} 秒</span>}
          {x.times > 1 ? <span>{x.times} 回</span> : null}
          {vals.map(([k, v]) => <span key={k} className="font-mono text-(--s5)">:{k} = {v}</span>)}
          {conds.map(([k, v]) => <span key={k} className="font-mono">条件 {k}: {v}</span>)}
        </div>
      </button>
      <span className="flex shrink-0 items-center gap-0.5">
        <Button variant="ghost" size="icon-xs" title={x.pinned ? "固定を解除" : "固定（上に残す）"} className={cn(x.pinned ? "text-primary" : "text-muted-foreground opacity-0 group-hover:opacity-100")}><PinIcon className={cn(x.pinned && "fill-current")} /></Button>
        <Button variant="ghost" size="icon-xs" title="削除" className="text-muted-foreground opacity-0 group-hover:opacity-100"><XIcon /></Button>
        <Button variant="outline" size="xs" title="呼び出して実行" onClick={go}><PlayIcon />実行</Button>
      </span>
    </li>
  );
}

export function HistoryButton() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const names = new Set(st.tables.value.map((t) => t.name.toUpperCase()));
  const all = items.value.filter((x) => !q || x.text.toLowerCase().includes(q.toLowerCase()));
  const pinned = all.filter((x) => x.pinned);
  const rest = all.filter((x) => !x.pinned);
  const days = [...new Set(rest.map((x) => dayText(x.at)))];
  const today = dayText(Date.now());
  const yesterday = dayText(Date.now() - 86400000);
  const pick = (x: HistoryItem) => { st.mode.value = x.lang; (x.lang === "sparql" ? st.sparql : st.sql).value = x.text; st.values.value = { ...st.values.value, ...x.values }; setOpen(false); };
  const head = (t: React.ReactNode) => <h4 className="sticky top-0 z-10 border-b border-border/50 bg-popover px-3 py-1 text-[11px] font-semibold text-muted-foreground">{t}</h4>;
  const list = (xs: HistoryItem[]) => <ul>{xs.map((x) => <Row key={keyOf(x)} x={x} names={names} pick={() => pick(x)} go={() => { pick(x); void st.run(); }} />)}</ul>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button id="btnHistory" variant="outline" size="sm" title="実行した SQL・SPARQL の呼び出し"><HistoryIcon />履歴</Button></PopoverTrigger>
      <PopoverContent align="start" className="flex max-h-[32rem] w-[44rem] flex-col p-0">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" className="h-7 pl-7 text-xs" placeholder="表・列・値・コメントで検索" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Toggle size="sm" variant="outline" className="h-7 px-2 text-xs">失敗を隠す</Toggle>
          <Button variant="ghost" size="xs" className="text-muted-foreground"><Trash2Icon />すべて削除…</Button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {pinned.length ? <>{head("固定")}{list(pinned)}</> : null}
          {days.map((d) => <div key={d}>{head(d === today ? "今日" : d === yesterday ? "昨日" : d)}{list(rest.filter((x) => dayText(x.at) === d))}</div>)}
        </div>
        <Note className="border-t px-3 py-1.5">クリックで入力欄へ（実行はしない）。入力欄で <Key>Alt</Key>+<Key>↑</Key>・<Key>↓</Key> でも前後の履歴を呼び出し</Note>
      </PopoverContent>
    </Popover>
  );
}
