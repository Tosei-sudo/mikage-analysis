// 内容・コメントの文: 改行のまま、@人・TKT-番号・アドレスを押せるように。書く欄は @ で人の候補を出す。
import { useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { Person } from "./api";
import { filesIn } from "../core/picked-files";
import { foldText, mentionParts, sameUser } from "./model";
import { knowledgeOn } from "../ui/graph/state";
import { PersonMark, personChoices } from "./parts";
import * as st from "./state";

const PIECE = /(TKT-\d{6,9}|\bKN-[0-9A-Z]{8}\b|https?:\/\/[^\s<>"'（）「」、。]+)/g;

function pieces(text: string): ReactNode[] {
  return text.split(PIECE).map((s, i) => {
    if (i % 2 === 0) return s;
    if (s.startsWith("KN-")) return knowledgeOn.value ? <a key={i} href={`#knowledge/${s}`} title="ナレッジで開く" className="text-primary hover:underline">{s}</a> : s;
    if (s.startsWith("TKT-")) return <button key={i} type="button" className="text-primary hover:underline" onClick={() => void st.openTicket(s)}>{s}</button>;
    return <a key={i} href={s} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">{s}</a>;
  });
}
export function TicketText({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("text-sm leading-relaxed break-words whitespace-pre-wrap", className)}>
      {mentionParts(text, st.callNames.value).map((p, i) => (p.user
        ? <span key={i} className={cn("rounded px-0.5 font-semibold text-primary", sameUser(p.user, st.me()) && "bg-accent")} title={p.user}>@{st.nameOf(p.user)}</span>
        : <span key={i}>{pieces(p.text)}</span>))}
    </div>
  );
}

/** 書く欄。@ を打つと人の候補（上下と Enter で選ぶ）。Ctrl+Enter は onSend、画像などの貼り付けは onFiles。 */
export function WriteBox({ value, onChange, onSend, onFiles, label, placeholder, rows = 3, className, autoFocus, disabled, ref }: {
  value: string; onChange: (text: string) => void; onSend?: () => void; onFiles?: (files: File[]) => void; label: string; placeholder?: string; rows?: number;
  className?: string; autoFocus?: boolean; disabled?: boolean; ref?: Ref<HTMLTextAreaElement>;
}) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  /** 打っている @ の位置と、その後ろの文字。 */
  const [at, setAt] = useState<{ from: number; q: string } | null>(null);
  const [sel, setSel] = useState(0);
  const list: Person[] = at ? personChoices(st.people.peek()).filter((c) => foldText(`${c.label} ${c.words}`).includes(foldText(at.q))).slice(0, 8).map((c) => ({ user: c.value, name: c.label })) : [];
  const look = (el: HTMLTextAreaElement) => {
    const m = /(?:^|[\s、。（「])@([^\s@]{0,20})$/.exec(el.value.slice(0, el.selectionStart));
    setAt(m && el.selectionStart === el.selectionEnd ? { from: el.selectionStart - m[1].length - 1, q: m[1] } : null);
    setSel(0);
  };
  const put = (p: Person) => {
    const el = own.current;
    if (!el || !at) return;
    // 同じ名前の人がいれば、ユーザー名で
    const head = `${value.slice(0, at.from)}@${st.people.peek().filter((x) => x.name === p.name).length > 1 ? p.user : p.name} `;
    onChange(head + value.slice(el.selectionStart));
    setAt(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(head.length, head.length); });
  };
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (at && list.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setSel((n) => (n + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length); return; }
      if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") { e.preventDefault(); put(list[sel]); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setAt(null); return; }
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && onSend) { e.preventDefault(); onSend(); }
  };
  return (
    <div className={cn("relative", className)}>
      <Textarea ref={(el) => { own.current = el; if (typeof ref === "function") ref(el); else if (ref) ref.current = el; }} aria-label={label} placeholder={placeholder} rows={rows} value={value} autoFocus={autoFocus} disabled={disabled}
        className="field-sizing-content max-h-80 min-h-0 text-sm" style={{ minHeight: `${rows * 1.25 + 0.9}rem` }} onChange={(e) => { onChange(e.target.value); look(e.target); }} onKeyDown={keys} onBlur={() => setTimeout(() => setAt(null), 150)}
        onPaste={(e: ClipboardEvent) => { const files = filesIn(e.clipboardData); if (files.length && onFiles) { e.preventDefault(); onFiles(files); } }} />
      {at && list.length ? (
        <div role="listbox" aria-label="通知する相手" className="absolute bottom-full left-0 z-20 mb-1 w-60 rounded-md border bg-popover p-1 shadow-md">
          {list.map((p, i) => <button key={p.user} type="button" role="option" aria-selected={i === sel} className={cn("flex w-full rounded-sm px-2 py-1 text-sm", i === sel && "bg-accent")} onMouseDown={(e) => { e.preventDefault(); put(p); }}><PersonMark user={p.user} name /></button>)}
        </div>
      ) : null}
    </div>
  );
}
