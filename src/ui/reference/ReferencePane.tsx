// リファレンス（右の欄）: 検索と一覧、項目（書き方・値・例と結果・注意・Oracle では・関連）。例は、開いている SQL・SPARQL の入力欄に入れられる。
// 本文は src/reference/、開くまで読まない（ReferenceRoom.tsx）。窓（ダイアログ）を開いたままでも、検索と挿入ができるようにしてある。
import { type KeyboardEvent, type ReactNode, Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, CopyIcon, SearchIcon, TextCursorInputIcon, Undo2Icon, XIcon } from "lucide-react";
import { FocusScope } from "radix-ui/internal";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Key, Note } from "@/components/app";
import { bookOf, entryAt, entryOfError, grouped, search } from "../../reference/find";
import { SPARQL } from "../../reference/sparql";
import SPARQL_RESULTS from "../../reference/sparql-results.json";
import { SQL } from "../../reference/sql";
import SQL_RESULTS from "../../reference/sql-results.json";
import { type Chapter, type Entry, type Example, type Lang, type Results, LANG_NAME, chapterName, resultKey } from "../../reference/types";
import { useSideRoom } from "../side-room";
import { TOKEN } from "../sql/parts";
import { sparqlPieces } from "../sql/sparql-words";
import { pieces } from "../sql/words";
import { ask, closeReference, field, fieldLang, fieldName, lang, put, replaceAll, trail, turnTo, words } from "./open";

/** 欄の幅（px）。 */
const WIDTH = 400;
const BOOKS = {
  sql: { book: bookOf("sql", SQL), results: SQL_RESULTS as Results, chapters: grouped("sql", SQL) },
  sparql: { book: bookOf("sparql", SPARQL), results: SPARQL_RESULTS as Results, chapters: grouped("sparql", SPARQL) },
};
/** 出している本。 */
const now = () => BOOKS[lang.value];

// ---- 文と式の見た目 -------------------------------------------------------------------------------

/** 文: **太字** と `式`。 */
function Rich({ text }: { text: string }) {
  return (
    <>{text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((t, i) => (
      t.startsWith("**") ? <b key={i}>{t.slice(2, -2)}</b>
        : t.startsWith("`") ? <code key={i} className="rounded-sm bg-muted px-1 py-px text-[0.92em] break-words">{t.slice(1, -1)}</code>
        : <Fragment key={i}>{t}</Fragment>
    ))}</>
  );
}

const LINK = "refLink rounded-sm text-left text-xs text-primary hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none";

/** 色分けした SQL・SPARQL。 */
function Code({ text, className }: { text: string; className?: string }) {
  const l = lang.value;
  const parts = useMemo(() => (l === "sparql" ? sparqlPieces(text) : pieces(text, new Set(text.match(/\bTBL_\w+/g) ?? []))), [text, l]);
  return (
    <pre className={cn("overflow-x-auto rounded-md border bg-muted/60 px-2.5 py-2 font-mono text-xs leading-relaxed break-words break-keep whitespace-pre-wrap", className)}>
      {parts.map(([k, v], i) => (TOKEN[k] ? <span key={i} className={cn(TOKEN[k], (k === "tbl" || k === "param") && "whitespace-nowrap")}>{v}</span> : v))}
    </pre>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h4 className="mb-1 text-xs font-semibold text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

/** 例の結果（見本の表のもの。手元の表とは違う）。 */
function ResultGrid({ r, sample }: { r: Results[string]; sample: boolean }) {
  const number = r.columns.map((_c, k) => r.rows.some((row) => typeof row[k] === "number"));
  return (
    <div className="refResult overflow-x-auto">
      <Note>結果{sample ? <>（<button type="button" className={LINK} onClick={() => go("sample")}>{lang.value === "sparql" ? "見本の記録" : "見本の表"}</button>）</> : null}</Note>
      <table className="w-full border-collapse text-xs">
        <thead><tr>{r.columns.map((c, i) => <th key={i} className={cn("border-b px-1.5 py-1 text-left font-semibold whitespace-nowrap text-muted-foreground", number[i] && "text-right")}>{c}</th>)}</tr></thead>
        <tbody>
          {r.rows.map((row, i) => (
            <tr key={i}>{row.map((v, k) => (
              <td key={k} className={cn("border-b border-border/60 px-1.5 py-1 align-top", number[k] ? "text-right tabular-nums" : "min-w-12", v === null && "text-muted-foreground italic")}>{v === null ? "NULL" : String(v)}</td>
            ))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- 入力欄 ---------------------------------------------------------------------------------------

interface Target { area: HTMLTextAreaElement; name: string; lang: Lang; blank: boolean; expr: boolean }
/** 例を入れる入力欄（窓の開け閉めや入力で変わるので、見直しながら）。 */
function useTarget(): Target | null {
  const read = (): Target | null => {
    const a = field();
    return a ? { area: a, name: fieldName(a), lang: fieldLang(a), blank: !a.value.trim(), expr: a.dataset.sqlKind === "expr" } : null;
  };
  const [target, set] = useState(read);
  useEffect(() => {
    const look = () => set((was) => {
      const now = read();
      return was?.area === now?.area && was?.blank === now?.blank && was?.name === now?.name && was?.lang === now?.lang ? was : now;
    });
    look();
    const timer = setInterval(look, 400);
    document.addEventListener("focusin", look);
    document.addEventListener("input", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("focusin", look);
      document.removeEventListener("input", look);
    };
  }, []);
  return target;
}

/** 例の下のボタン: 空の欄には文ごと、書きかけの欄にはカーソルの位置に部分（部分がなければ、文を例に置き換え）。 */
function ExampleButtons({ x, target }: { x: Example; target: Target | null }) {
  const [undo, setUndo] = useState<{ area: HTMLTextAreaElement; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  // 指標の式の欄に入るのは、式（部分）だけ
  const partly = Boolean(target && (target.expr || !target.blank) && x.part);
  const can = Boolean(target && (partly || !target.expr));
  const written = Boolean(target && !target.blank);
  const whole = () => {
    if (!target) return;
    const { area } = target;
    const before = area.value;
    replaceAll(area, x.code);
    if (before.trim()) setUndo({ area, text: before });
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button type="button" variant="outline" size="xs" className="refInsert" disabled={!can} onClick={partly ? () => put(target!.area, x.part!) : whole}
        title={!target ? `${LANG_NAME[lang.value]} の入力欄を開くと挿入可能` : !can ? "式の欄に挿入する部分なし" : `「${target.name}」に挿入: ${partly ? x.part : "例の文"}`}>
        <TextCursorInputIcon />{!written ? "入力欄に挿入" : partly || !can ? "カーソルの位置に挿入" : "例に置き換え"}
      </Button>
      {written && partly && !target!.expr ? <Button type="button" variant="outline" size="xs" className="refReplace" title={`「${target!.name}」の文を例に置き換え`} onClick={whole}>例に置き換え</Button> : null}
      <Button type="button" variant="outline" size="xs" className="refCopy" onClick={() => void navigator.clipboard.writeText(x.code).then(() => setCopied(true))}>
        {copied ? <><CheckIcon />コピー済み</> : <><CopyIcon />コピー</>}
      </Button>
      {undo?.area.isConnected && undo.area.value === x.code ? (
        <Button type="button" variant="ghost" size="xs" className="refUndo text-primary" onClick={() => { replaceAll(undo.area, undo.text); setUndo(null); }}><Undo2Icon />置き換え前に戻す</Button>
      ) : null}
    </div>
  );
}

// ---- 項目 -----------------------------------------------------------------------------------------

/** 名前が語（SELECT・COUNT …）なら等幅、日本語の見出しならふつうの字。 */
const codeName = (x: Entry) => (/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u.test(x.name) ? "" : "font-mono");
const go = (id: string) => { if (trail.value.at(-1) !== id) trail.value = [...trail.value, id]; };

function Detail({ x, target }: { x: Entry; target: Target | null }) {
  const examples = x.examples ?? [];
  // 関数は 書き方 → 引数 → 説明、ほかは 説明 → 一覧（説明の「次のとおり」が一覧を指す）
  const fn = x.chapter === "function" || x.chapter === "mikage";
  // 接頭辞と名前（種類:組織）の間では折り返さない（U+2060）
  const args = x.args ? (
    <Part title={fn ? "値" : "一覧"}>
      <dl className="grid grid-cols-[minmax(5.5rem,auto)_minmax(0,1fr)] text-xs">
        {x.args.map(([k, v]) => (
          <Fragment key={k}>
            <dt className="max-w-36 border-b border-border/60 py-1 pr-2 font-mono break-words break-keep">{k.replace(/:(?=\p{L})/gu, ":\u2060")}</dt>
            <dd className="border-b border-border/60 py-1"><Rich text={v} /></dd>
          </Fragment>
        ))}
      </dl>
    </Part>
  ) : null;
  const text = x.body ? <div className="flex flex-col gap-1.5">{x.body.map((t) => <p key={t}><Rich text={t} /></p>)}</div> : null;
  return (
    <article className="refItem flex flex-col gap-3.5 text-[13px] leading-relaxed" data-id={x.id}>
      <header>
        <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("text-base leading-snug font-semibold break-words", codeName(x))}>{x.name}</span>
          {x.chapter === "mikage" ? <Badge variant="secondary" className="bg-accent text-[11px] font-normal text-primary">MIKAGE の関数</Badge> : null}
        </h3>
        <p className="mt-0.5"><Rich text={x.short} /></p>
      </header>
      {x.form ? <Part title="書き方"><Code text={x.form} /></Part> : null}
      {fn ? <>{args}{text}</> : <>{text}{args}</>}
      {examples.length ? (
        <Part title="例">
          <div className="flex flex-col gap-3.5">
            {examples.map((e, i) => (
              <div key={i} className="refExample flex flex-col gap-1.5">
                {e.title ? <p className="text-xs">{e.title}</p> : null}
                <Code text={e.code} />
                <ExampleButtons x={e} target={target} />
                {e.varies ? <Note>結果は{e.varies}</Note> : <ResultGrid r={now().results[resultKey(x.id, i)]} sample={x.id !== "sample" && /\bTBL_|[\p{L}]:/u.test(e.code)} />}
              </div>
            ))}
          </div>
        </Part>
      ) : null}
      {x.notes ? <Part title="注意"><ul className="flex list-disc flex-col gap-1 pl-4.5">{x.notes.map((t) => <li key={t}><Rich text={t} /></li>)}</ul></Part> : null}
      {x.oracle ? <Part title="Oracle では"><p className="font-mono text-xs break-words">{x.oracle}</p></Part> : null}
      {x.see?.length ? (
        <Part title="関連">
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {x.see.map((id) => <button key={id} type="button" className={LINK} onClick={() => go(id)}>{now().book.byId.get(id)!.name}</button>)}
          </div>
        </Part>
      ) : null}
    </article>
  );
}

// ---- 一覧 -----------------------------------------------------------------------------------------

function Rows({ items }: { items: Entry[] }) {
  return (
    <ul className="overflow-hidden rounded-md border">
      {items.map((x) => (
        <li key={x.id} className="border-b last:border-b-0">
          <button type="button" className="refRow block w-full px-2.5 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none" data-id={x.id} onClick={() => go(x.id)}>
            <span className={cn("block text-xs font-semibold break-words", codeName(x))}>{x.name}</span>
            <span className="block text-xs text-muted-foreground">{x.short}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 検索の結果: 合いの良い順に、章と節でまとめて。 */
function Found() {
  const hits = useMemo(() => search(now().book, words.value), [words.value, lang.value]);
  const groups = new Map<string, Entry[]>();
  for (const x of hits.slice(0, 40)) {
    const head = `${chapterName(lang.value, x.chapter)} ▸ ${x.group}`;
    groups.set(head, [...(groups.get(head) ?? []), x]);
  }
  return (
    <>
      <Note aria-live="polite">「{words.value.trim()}」に合う項目　{hits.length ? `${hits.length} 件` : "なし。別の言葉で検索するか、下の章から選択"}</Note>
      {[...groups].map(([head, items]) => <section key={head}><h4 className="mb-1 text-xs font-semibold text-muted-foreground">{head}</h4><Rows items={items} /></section>)}
      {hits.length ? null : <Chapters />}
    </>
  );
}

/** 章の一覧（押すと開く）。 */
function Chapters() {
  const [open, setOpen] = useState<Chapter[]>(["howto"]);
  return (
    <div className="flex flex-col gap-1">
      {now().chapters.map((c) => {
        const on = open.includes(c.chapter);
        return (
          <section key={c.chapter} className="refChapter">
            <button type="button" aria-expanded={on} className="flex w-full items-center gap-1 rounded-sm px-1 py-1 text-left text-sm font-semibold hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
              onClick={() => setOpen(on ? open.filter((k) => k !== c.chapter) : [...open, c.chapter])}>
              <ChevronRightIcon className={cn("size-4 text-muted-foreground transition-transform", on && "rotate-90")} />
              <span className="flex-1">{c.name}</span>
              <span className="text-xs font-normal text-muted-foreground tabular-nums">{c.groups.reduce((n, [, l]) => n + l.length, 0)}</span>
            </button>
            {on ? (
              <div className="flex flex-col gap-2 pt-1 pb-2 pl-1">
                {c.groups.map(([g, items]) => <div key={g}><h5 className="mb-1 text-xs text-muted-foreground">{g}</h5><Rows items={items} /></div>)}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

// ---- 欄 -------------------------------------------------------------------------------------------

const stay = (e: Event) => e.preventDefault();

export function ReferencePane() {
  const box = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [turn, setTurn] = useState(0);
  const seen = useTarget();
  const target = seen?.lang === lang.value ? seen : null;
  const { book } = now();
  const x = book.byId.get(trail.value.at(-1) ?? "");
  const before = book.byId.get(trail.value.at(-2) ?? "");
  useSideRoom("reference", WIDTH);

  // 開くときに頼まれたもの（F1 のカーソルの所・エラーの文）を引く
  const asked = ask.value;
  useEffect(() => {
    if (!asked) return;
    ask.value = null;
    const hit = "id" in asked ? book.byId.get(asked.id) ?? null : "error" in asked ? entryOfError(book, asked.error) : entryAt(book, asked.text, asked.caret);
    trail.value = hit ? [hit.id] : [];
    if (!hit) words.value = "";
  }, [asked]);
  // 使う入力欄の言語が替わったら、本も替える（手で選んだ本は、次に替わるまでそのまま）
  const was = useRef(seen?.lang);
  useEffect(() => {
    if (!seen || seen.lang === was.current) return;
    was.current = seen.lang;
    turnTo(seen.lang);
  }, [seen]);
  useEffect(() => {
    // ボタンで開いたときは検索から（F1・「直し方」では、入力欄にカーソルを残す）
    if (!asked) input.current?.focus();
    // 窓（Dialog）を開いている間、窓の外のホイールは止められている（react-remove-scroll が document で）。欄の中だけは通す
    const el = box.current!;
    const pass = (e: Event) => e.stopPropagation();
    const kinds = ["wheel", "touchstart", "touchmove"] as const;
    for (const k of kinds) el.addEventListener(k, pass, { passive: true });
    return () => { for (const k of kinds) el.removeEventListener(k, pass); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    body.current?.scrollTo(0, 0);
    // 押した行・関連のボタンは画面から消える: カーソルを欄に残す（Esc・↑↓・スクロールのキーが、続けて欄に効く）
    if (document.activeElement === document.body) body.current?.focus({ preventScroll: true });
  }, [x?.id, words.value, lang.value]);

  /** 検索の欄の ↑↓・Enter で一覧を移る。Esc は、検索を消す → 一覧に戻る → 閉じる。 */
  const onKeys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (x) trail.value = [];
      else if (words.value) words.value = "";
      else closeReference();
      return;
    }
    const rows = [...(body.current?.querySelectorAll<HTMLElement>(".refRow") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const searching = document.activeElement === input.current;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && (searching || at >= 0)) {
      e.preventDefault();
      const next = at + (e.key === "ArrowDown" ? 1 : -1);
      (next < 0 ? input.current : rows[next])?.focus();
    } else if (e.key === "Enter" && searching && words.value.trim()) {
      e.preventDefault();
      rows[0]?.click();
    }
  };
  return (
    <aside ref={box} aria-label={`${LANG_NAME[lang.value]} リファレンス`} data-keep-dialog style={{ width: WIDTH }} onKeyDown={onKeys} onPointerDownCapture={() => setTurn((n) => n + 1)}
      className="refPane pointer-events-auto relative z-[60] flex min-h-0 shrink-0 flex-col border-l bg-background shadow-[-6px_0_14px_-10px_rgb(0_0_0/0.25)]">
      {/* 窓（Dialog）は、外の入力欄に移ったカーソルを窓の中に戻す。上に別の囲い（何も囲わない）を積むと休むので、欄に触れるたびに積み直す */}
      <FocusScope.Root key={turn} asChild onMountAutoFocus={stay} onUnmountAutoFocus={stay}><span hidden /></FocusScope.Root>
      <header className="flex flex-col gap-2 border-b px-3.5 pt-2.5 pb-3">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-sm font-semibold">リファレンス</h2>
          <ToggleGroup type="single" variant="outline" size="sm" value={lang.value} aria-label="リファレンスの言語" className="refLang" onValueChange={(v) => { if (v) turnTo(v as Lang); }}>
            {(["sql", "sparql"] as const).map((l) => <ToggleGroupItem key={l} value={l} className="h-6 px-2.5 text-xs">{LANG_NAME[l]}</ToggleGroupItem>)}
          </ToggleGroup>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="リファレンスを閉じる" title="閉じる" onClick={closeReference}><XIcon /></Button>
        </div>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input ref={input} type="search" className="h-8 pl-8 text-[13px]" placeholder="関数・書き方・目的で検索" aria-label="リファレンスを検索" value={words.value}
            onChange={(e) => { words.value = e.target.value; trail.value = []; }} />
        </div>
      </header>
      <div ref={body} tabIndex={-1} className="refBody flex outline-none min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3">
        {x ? (
          <>
            <nav aria-label="現在の場所" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <button type="button" className={cn(LINK, "refBack inline-flex items-center gap-1")} onClick={() => { trail.value = before ? trail.value.slice(0, -1) : []; }}>
                <ArrowLeftIcon className="size-3.5" />{before ? before.name.split("・")[0] : words.value.trim() ? `「${words.value.trim()}」の結果` : "一覧"}
              </button>
              {before ? <button type="button" className={LINK} onClick={() => { trail.value = []; }}>一覧</button> : null}
              <span>{chapterName(lang.value, x.chapter)} ▸ {x.group}</span>
            </nav>
            <Detail key={x.id} x={x} target={target} />
          </>
        ) : words.value.trim() ? <Found /> : <Chapters />}
      </div>
      <Note className="flex flex-wrap gap-x-3 border-t px-3.5 py-1.5">
        <span>入力欄で <Key>F1</Key> を押すと、カーソルの位置の語を表示</span>
        {target ? <span className="refTarget">挿入先: {target.name}</span> : seen ? <span className="refTarget">挿入先: {LANG_NAME[lang.value]} の入力欄なし</span> : null}
      </Note>
    </aside>
  );
}
