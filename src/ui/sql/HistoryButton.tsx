// 「履歴」: 実行した SQL・SPARQL を新しい順に並べる。押すと入力欄へ（実行はしない）、右の「実行」は呼び出してそのまま実行。
import { type KeyboardEvent, type ReactNode, useMemo, useState } from "react";
import { HistoryIcon, PinIcon, PlayIcon, SearchIcon, Trash2Icon, Undo2Icon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Toggle } from "@/components/ui/toggle";
import { Key, Note } from "@/components/app";
import { modal } from "../../core/esri.js";
import { mikage } from "../../core/mikage";
import { el } from "../../core/util.js";
import { clockText, dayText } from "../../core/zone";
import { type HistoryItem, type Query, MAX_ITEMS, bodyOf, keyOf, matches, titleOf } from "../../history/model";
import { stamp } from "../../work/store";
import * as history from "./history";
import { TOKEN } from "./parts";
import { pick, restore } from "./recall";
import { sparqlPieces } from "./sparql-words";
import * as st from "./state";
import { pieces } from "./words";

const DAY_MS = 86_400_000;

/** 問いの頭の 2 行（色分けつき）。 */
function Code({ x, names }: { x: Query; names: Set<string> }) {
  const body = bodyOf(x.text);
  const parts = useMemo(() => (x.lang === "sparql" ? sparqlPieces(body) : pieces(body, names)), [x.lang, body, names]);
  return (
    <span className="line-clamp-2 font-mono text-xs break-words whitespace-pre-wrap">
      {parts.map(([k, v], i) => (TOKEN[k] ? <span key={i} className={TOKEN[k]}>{v}</span> : v))}
    </span>
  );
}

/** 値・読み込み条件の 1 つ。 */
const Extra = ({ children, title, className }: { children: ReactNode; title: string; className?: string }) => (
  <span className={cn("max-w-72 overflow-hidden text-ellipsis whitespace-nowrap font-mono", className)} title={title}>{children}</span>
);

function Row({ x, names, onPick, onRun }: { x: HistoryItem; names: Set<string>; onPick: () => void; onRun: () => void }) {
  const title = titleOf(x.text);
  // マウスを載せたとき・キーで来たときだけ出すボタン
  const quiet = "text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100";
  return (
    <li className="historyItem group flex items-start gap-2 border-b border-border/50 px-3 py-2 last:border-b-0 focus-within:bg-muted/60 hover:bg-muted/60">
      <button type="button" className="historyPick flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm text-left focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none" title="入力欄へ" onClick={onPick}>
        {title ? <span className="overflow-hidden text-ellipsis whitespace-nowrap text-xs font-semibold">{title}</span> : null}
        <Code x={x} names={names} />
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
          <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">{x.lang === "sparql" ? "SPARQL" : "SQL"}</Badge>
          <span>{x.pinned ? stamp(x.at) : clockText(x.at)}</span>
          {x.error ? <span className="max-w-96 overflow-hidden text-ellipsis whitespace-nowrap text-destructive" title={x.error}>{x.error === "取消" ? x.error : `失敗: ${x.error}`}</span>
            : <span>{(x.rows ?? 0).toLocaleString("ja-JP")} 行・{x.seconds.toFixed(1)} 秒</span>}
          {x.times > 1 ? <span>{x.times} 回</span> : null}
          {Object.entries(x.values).map(([k, v]) => <Extra key={k} title={v} className="text-(--s5)">:{k} = {v.slice(0, 80)}</Extra>)}
          {Object.entries(x.conditions).map(([k, v]) => <Extra key={k} title={`読み込み条件 ${k}: ${v}`}>条件 {k}: {v.slice(0, 80)}</Extra>)}
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-0.5">
        <Button variant="ghost" size="icon-xs" title={x.pinned ? "固定を解除" : "固定（上に残し、上限で消さない）"} aria-label={x.pinned ? "固定を解除" : "固定"} aria-pressed={x.pinned}
          className={x.pinned ? "text-primary" : quiet} onClick={() => void history.pin(x, !x.pinned)}><PinIcon className={cn(x.pinned && "fill-current")} /></Button>
        <Button variant="ghost" size="icon-xs" title="履歴から削除" aria-label="履歴から削除" className={quiet} onClick={() => void history.remove(x)}><XIcon /></Button>
        <Button variant="outline" size="xs" title="入力欄へ呼び出して実行" disabled={st.running.value} onClick={onRun}><PlayIcon />実行</Button>
      </span>
    </li>
  );
}

async function askClear(): Promise<void> {
  const pinned = history.items.value.filter((x) => x.pinned).length;
  const ok = await modal("履歴をすべて削除", [
    el("p", { text: `履歴 ${(history.items.value.length - pinned).toLocaleString("ja-JP")} 件を削除（取り消し不可）${pinned ? `。固定した ${pinned} 件は残る` : ""}` }),
  ], [{ label: "取消", value: null }, { label: "削除", value: true, cls: "danger" }]);
  if (ok) await history.clear();
}

/** 一覧の中を ↑・↓ で移る（検索の欄からも）。Enter は選んだもの、検索の欄ではいちばん上のものを入力欄へ。 */
function onKeys(e: KeyboardEvent<HTMLElement>): void {
  const box = e.currentTarget;
  const rows = [...box.querySelectorAll<HTMLElement>(".historyPick")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const search = box.querySelector<HTMLElement>("input[type=search]");
  if (document.activeElement !== search && at < 0) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next = at + (e.key === "ArrowDown" ? 1 : -1);
    (next < 0 ? search : rows[next])?.focus();
  } else if (e.key === "Enter" && at < 0 && !e.nativeEvent.isComposing) {
    e.preventDefault();
    rows[0]?.click();
  }
}

/** focusEditor: 閉じたあと、入力欄へ移る。 */
export function HistoryButton({ focusEditor }: { focusEditor: () => void }) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState("");
  const [hideFailed, setHideFailed] = useState(false);
  const all = history.items.value;
  const names = useMemo(() => new Set([...st.tables.value, ...st.localTables()].map((t) => t.name.toUpperCase())), [st.tables.value, st.pageTables.value]);
  const shown = useMemo(() => all.filter((x) => (!hideFailed || !x.error) && matches(x, words)), [all, hideFailed, words]);
  // 呼び出しで置き換えた入力のうち、履歴にない（実行していない）もの
  const kept = useMemo(() => new Set(all.map(keyOf)), [all]);
  const drafts = Object.values(history.places.value).flatMap((p) => (p && p.draft.text.trim() && !kept.has(keyOf(p.draft)) ? [p.draft] : []));
  const today = dayText(Date.now());
  const yesterday = dayText(Date.now() - DAY_MS);
  const dayWord = (day: string) => (day === today ? "今日" : day === yesterday ? "昨日" : day.slice(0, 4) === today.slice(0, 4) ? day.slice(5).replace("-", "/") : day.replaceAll("-", "/"));
  const groups: [string, HistoryItem[]][] = [["固定", shown.filter((x) => x.pinned)]];
  for (const x of shown.filter((y) => !y.pinned)) {
    const day = dayWord(dayText(x.at));
    const last = groups[groups.length - 1];
    if (last[0] === day) last[1].push(x);
    else groups.push([day, [x]]);
  }
  const choose = (x: Query, run = false) => {
    pick(x);
    setOpen(false);
    if (run) void st.run();
  };
  const change = (next: boolean) => {
    setOpen(next);
    if (next) {
      setWords("");
      void history.load();
    }
  };
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger asChild><Button id="btnHistory" variant="outline" size="sm" title="実行した SQL・SPARQL の一覧と呼び出し"><HistoryIcon />履歴</Button></PopoverTrigger>
      <PopoverContent align="start" aria-label="クエリの履歴" onKeyDown={onKeys} onCloseAutoFocus={(e) => { e.preventDefault(); focusEditor(); }}
        className="historyList flex max-h-[min(34rem,var(--radix-popover-content-available-height))] w-[44rem] max-w-[calc(100vw-1rem)] flex-col p-0">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <div className="relative flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" className="h-7 pl-7 text-xs" placeholder="表・列・値・コメントで検索" aria-label="履歴を検索" value={words} onChange={(e) => setWords(e.target.value)} />
          </div>
          <Toggle size="sm" variant="outline" className="h-7 px-2 text-xs" pressed={hideFailed} onPressedChange={setHideFailed}>失敗を隠す</Toggle>
          <Button variant="ghost" size="xs" className="text-muted-foreground" disabled={!all.some((x) => !x.pinned)} onClick={() => { setOpen(false); void askClear(); }}><Trash2Icon />すべて削除…</Button>
        </div>
        {history.problem.value ? <Note className="border-b px-3 py-1.5 text-destructive">履歴の読み込みに失敗: {history.problem.value}</Note> : null}
        <div className="min-h-0 flex-1 overflow-auto">
          {drafts.map((d) => (
            <button key={d.lang} type="button" className="historyDraft flex w-full items-start gap-2 border-b bg-accent/50 px-3 py-2 text-left hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset"
              onClick={() => { restore(d.lang); setOpen(false); }}>
              <Undo2Icon className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <span className="min-w-0"><span className="block text-xs font-semibold">呼び出す前の入力に戻す</span><Code x={d} names={names} /></span>
            </button>
          ))}
          {groups.map(([head, list]) => (list.length ? (
            <section key={head} aria-label={head}>
              <h4 className="sticky top-0 z-10 border-b border-border/50 bg-popover px-3 py-1 text-[11px] font-semibold text-muted-foreground">{head}</h4>
              <ul>{list.map((x) => <Row key={keyOf(x)} x={x} names={names} onPick={() => choose(x)} onRun={() => choose(x, true)} />)}</ul>
            </section>
          ) : null))}
          {shown.length ? null : <Note className="px-3 py-6 text-center">{all.length ? "条件に合う履歴なし" : "実行した SQL・SPARQL をここに表示"}</Note>}
        </div>
        <Note className="flex flex-wrap gap-x-3 gap-y-0.5 border-t px-3 py-1.5">
          <span>クリックで入力欄へ（実行はしない）。入力欄で <Key>Alt</Key>+<Key>↑</Key>・<Key>↓</Key> でも前後の履歴を呼び出し</span>
          <span>{mikage.history ? `この PC に新しい ${MAX_ITEMS} 件まで保存。結果の行の保存なし` : "ページを閉じると消去（MIKAGE から開くと、この PC に保存）"}</span>
        </Note>
      </PopoverContent>
    </Popover>
  );
}
