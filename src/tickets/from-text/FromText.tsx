// 新規チケットの窓の「文章から仮入力」: メール・チャット・メモの文章を貼ると、題名・内容・種類などを仮に入れる。登録はしない（人が確かめて「作成」）。
// 読むのは MIKAGE: 言葉の手がかり（窓口 draft）で先に入れ、生成 AI の設定があれば、種類と題名を差し替える（mikage/ticket-draft）。文章は残さない。
import { signal } from "@preact/signals-react";
import { useEffect, useRef, useState } from "react";
import { ChevronDownIcon, ClipboardPasteIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { askMikage } from "../../core/ask-mikage";
import { current, levelNamed } from "../../core/classification";
import { mikage } from "../../core/mikage";
import type { Option, Priority } from "../api";
import { isHidden } from "../fields/CustomFields";
import { leveled } from "../levels";
import * as m from "../model";
import * as st from "../state";
import { type DraftAnswer, type DraftField, NOTHING, type Pasted, type Reading, asksOf, better, filled, undone } from "./draft";

/** 仮入力のままの欄の色（欄を包む要素に）。 */
export const YELLOW = "[&_:is(input,textarea,button)[data-slot]]:bg-[color-mix(in_srgb,#facc15_22%,var(--background))]!";
/** 読める文章の長さ（MIKAGE の core/ticket_draft.py の TEXT_MAX）。 */
const TEXT_MAX = 15000;
/** 枠を開いているか（ページを閉じるまで。続けて作るときに開いたまま）。 */
const shown = signal(false);

const WORD: Record<DraftField, string> = { kind: "種類", title: "題名", body: "内容", part: "部品", priority: "優先度", due: "期限", assignee: "担当", level: "機密区分", errorCode: "エラー" };

function valueWord({ field, value }: Reading): string {
  switch (field) {
    case "kind": case "part": return st.optionOf(value)?.name ?? "";
    case "priority": return m.PRIORITY_WORD[value as Priority] ?? "";
    case "due": return `${m.shortDay(m.dayValue(value, true)!, Date.now())}（${"日月火水木金土"[new Date(value).getUTCDay()]}）`;
    case "assignee": return st.nameOf(value);
    case "level": return levelNamed(current.value, value)?.name ?? value;
    case "errorCode": return value;
    default: return "";
  }
}
function Read({ r }: { r: Reading }) {
  const value = valueWord(r);
  const from = r.ai ? "生成 AI" : r.field === "title" || r.field === "body" ? r.words : r.words === value ? "" : `「${r.words}」`;
  return <span className="whitespace-nowrap">{WORD[r.field]}{value ? `: ${value}` : ""}{r.kept ? "（入力済みのまま）" : from ? <span className="text-muted-foreground">（{from}）</span> : null}</span>;
}

/** 枠を開くボタン（開いているあいだは出さない）。 */
export const FromTextButton = () => (shown.value ? null : <Button variant="outline" className="ml-auto font-normal" title="メールやチャットの文章を貼って、題名・内容・種類などを仮に入れる" onClick={() => { shown.value = true; }}><ClipboardPasteIcon />文章から仮入力</Button>);

export function FromText({ d, change, kinds }: { d: st.Draft; change: (part: Partial<st.Draft>) => void; kinds: Option[] }) {
  const [busy, setBusy] = useState<"" | "words" | "ai">("");
  const [error, setError] = useState("");
  const run = useRef(new AbortController());
  const names = kinds.map((k) => k.name);
  const p = d.pasted ?? NOTHING;
  const open = shown.value;
  const stop = () => { run.current.abort(); run.current = new AbortController(); setBusy(""); setError(""); };
  // プロジェクトを替えたら・窓を閉じたら、待っている答えは使わない
  useEffect(() => stop, [d.project]);
  // 開いたとき: モデルの読み込みを先に（できなくても何も出さない）
  useEffect(() => {
    if (open && mikage.ticketDraft) void askMikage("mikage/ticket-draft", { kinds: names, prime: true }).catch(() => {});
  }, [open, d.project]);
  if (!open) return null;

  const work = Boolean(st.projectOf(d.project)?.can.work);
  const can = (f: DraftField): boolean =>
    (work || !["priority", "assignee", "due"].includes(f)) && (f !== "level" || leveled.value) && !isHidden(d.project, f);
  const now = () => { const x = st.creating.peek()!; return { set: x.set, pasted: x.pasted ?? NOTHING }; };
  const fill = async () => {
    if (!p.text.trim() || busy === "words") return;
    stop();
    const { signal: stopped } = run.current;
    setBusy("words");
    try {
      const a = await st.call<DraftAnswer>("draft", { project: d.project, text: p.text });
      if (stopped.aborted) return;
      const { set, pasted } = now();
      change(filled(set, pasted, a, can));
      const asks = asksOf(now().set, now().pasted);
      if (!mikage.ticketDraft || !(asks.title || (asks.kind && kinds.length > 1))) return;
      setBusy("ai");
      const got = await askMikage("mikage/ticket-draft", { text: a.set.body, kinds: asks.kind ? names : [], title: asks.title }, stopped);
      if (stopped.aborted) return;
      const { set: s, pasted: q } = now();
      change(better(s, q, { kind: kinds.find((k) => k.name === got.kind)?.id, title: typeof got.title === "string" ? got.title : "" }));
    } catch (e) {
      if (!stopped.aborted) setError(now().pasted.read.length ? `生成 AI からは回答なし（${(e as Error).message}）。言葉の手がかりだけで仮入力` : (e as Error).message);
    } finally {
      if (!stopped.aborted) setBusy("");
    }
  };
  const undo = () => { stop(); const { set, pasted } = now(); change({ set: undone(set, pasted), pasted: { ...NOTHING, text: pasted.text } }); };
  const write = (text: string) => change({ pasted: { ...now().pasted, text } });
  return (
    <section aria-label="文章から仮入力" className="flex flex-col gap-2 rounded-md border bg-accent/40 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <button type="button" aria-expanded className="flex items-center gap-1 text-sm font-semibold" title="たたむ" onClick={() => { shown.value = false; }}>文章から仮入力<ChevronDownIcon className="size-3.5 rotate-180 opacity-50" /></button>
        <span className="ml-auto text-xs text-muted-foreground">社外には送らない・保存しない</span>
      </div>
      <Textarea autoFocus aria-label="もとの文章" rows={4} maxLength={TEXT_MAX} className="max-h-60 min-h-24 bg-background" placeholder="届いたメールやチャットの文章を貼り付け" value={p.text} onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void fill(); } }} />
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Button size="sm" disabled={!p.text.trim() || busy === "words"} title="Ctrl+Enter でも仮入力" onClick={() => void fill()}>仮入力</Button>
        {p.put.length ? <Button variant="outline" size="sm" title="黄色の欄を空に戻す" onClick={undo}>元に戻す</Button> : null}
        <span role="status" className="flex items-center gap-1.5">
          {busy ? <Spinner className="size-3.5" /> : null}
          {busy === "ai" ? "生成 AI が種類と題名を読み取り中…" : p.put.length ? "黄色の欄が仮入力。作成の前に確認" : "空の欄だけに入れる。登録は「作成」を押したとき"}
        </span>
      </div>
      {error ? <div role="alert" className="text-xs text-destructive">{error}</div> : null}
      <Result p={p} />
    </section>
  );
}

function Result({ p }: { p: Pasted }) {
  if (!p.read.length) return null;
  return (
    <div role="region" aria-label="読み取り" className="flex flex-col gap-0.5 text-xs leading-5">
      <div className="flex flex-wrap gap-x-3"><b>読み取り</b>{p.read.filter((r) => r.field !== "body" || r.kept).map((r) => <Read key={r.field} r={r} />)}</div>
      {p.dropped.length ? <div className="text-muted-foreground">内容から除いた文: {p.dropped.join(" ").replaceAll("。 ", "。")}</div> : null}
      {p.notes.map((n) => <div key={n} className="text-warning">{n}</div>)}
    </div>
  );
}
