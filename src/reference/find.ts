// リファレンスの項目を引く（DOM なし）: 言葉で検索・カーソルの所の語（F1）・エラーの文。
import { ERRORS } from "./errors";
import { type Entry, CHAPTERS } from "./types";

/** 引くための索引（本文を読んだときに 1 回作る）。 */
export interface Book {
  items: Entry[];
  byId: Map<string, Entry>;
  /** 語（大文字）→ 項目。 */
  byKey: Map<string, Entry>;
}
export function bookOf(items: Entry[]): Book {
  return { items, byId: new Map(items.map((x) => [x.id, x])), byKey: new Map(items.flatMap((x) => (x.keys ?? []).map((k) => [k, x] as const))) };
}

// ---- 検索 ---------------------------------------------------------------------------------------

/** 比べる形: 全角・半角と大文字・小文字、カタカナ・ひらがなの違いを見ない。 */
const plain = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

const texts = new WeakMap<Entry, [score: number, text: string][]>();
/** 探すところと重み（名前・語 → 言い換え・説明 → 本文）。 */
function textsOf(x: Entry): [number, string][] {
  let t = texts.get(x);
  if (!t) {
    t = [
      [40, plain([x.name, ...(x.keys ?? [])].join(" "))],
      [20, plain(`${x.words ?? ""} ${x.short}`)],
      [8, plain(x.group)],
      [4, plain([x.form ?? "", x.oracle ?? "", ...(x.args ?? []).flat(), ...(x.body ?? []), ...(x.notes ?? [])].join(" "))],
    ];
    texts.set(x, t);
  }
  return t;
}

/** 言葉（空白区切りは、すべて含むもの）で探す。合いの良い順、同じなら章の順。 */
export function search(book: Book, words: string): Entry[] {
  const asked = plain(words).split(/\s+/).filter(Boolean);
  if (!asked.length) return [];
  const whole = words.trim().normalize("NFKC").toUpperCase();
  const hits: [number, number, Entry][] = [];
  book.items.forEach((x, i) => {
    let score = 0;
    for (const w of asked) {
      const best = textsOf(x).find(([, t]) => t.includes(w));
      if (!best) return;
      score += best[0];
      if (best[1].startsWith(w)) score += 10;
    }
    if (x.keys?.includes(whole)) score += 100;
    hits.push([score, i, x]);
  });
  return hits.sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, , x]) => x);
}

/** 章・節の順に並べた一覧（検索の結果も）。 */
export function grouped(items: Entry[]): { chapter: Entry["chapter"]; name: string; groups: [string, Entry[]][] }[] {
  return CHAPTERS.map(([chapter, name]) => {
    const groups = new Map<string, Entry[]>();
    for (const x of items) if (x.chapter === chapter) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
    return { chapter, name, groups: [...groups] };
  }).filter((c) => c.groups.length);
}

// ---- カーソルの所の語 -----------------------------------------------------------------------------

const PIECE = /(?<comment>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<str>'(?:[^']|'')*'?|"(?:[^"]|"")*"?)|(?<word>:?[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*)|(?<op>->>|->|\|\||<>|!=|<=|>=|[-+*/%=<>()])/gu;

/** カーソルの所の語の項目（2 語の GROUP BY なども。なければ、囲んでいる関数。どれもなければ null）。 */
export function entryAt(book: Book, sql: string, caret: number): Entry | null {
  const parts = [...sql.matchAll(PIECE)].map((m) => ({ at: m.index, end: m.index + m[0].length, text: m[0].toUpperCase(), kind: Object.keys(m.groups!).find((k) => m.groups![k] !== undefined)! }));
  // カーソルの右の語を先に（「|COUNT(」）、次に左の語（「COUNT|(」）
  const touch = parts.filter((p) => p.at <= caret && caret <= p.end && p.text !== "(" && p.text !== ")");
  for (const p of touch.reverse()) {
    if (p.kind === "comment") return book.byKey.get("--") ?? null;
    if (p.kind === "word" && p.text.startsWith(":")) return book.byKey.get(":") ?? null;
    if (p.kind === "str") continue;
    const i = parts.indexOf(p);
    const near = (k: number) => (parts[k]?.kind === "word" ? parts[k].text : "");
    const hit = [`${near(i - 1)} ${p.text}`, `${p.text} ${near(i + 1)}`, p.text, p.text.replace(/^([<>])=$/, "$1")].map((k) => book.byKey.get(k)).find(Boolean);
    if (hit) return hit;
  }
  // 囲んでいる関数: 左へ、閉じていない「(」の前の語
  let depth = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (p.end > caret && !(p.text === "(" && p.at < caret)) continue;
    if (p.text === ")") depth++;
    else if (p.text === "(" && depth-- === 0) {
      const hit = parts[i - 1]?.kind === "word" ? book.byKey.get(parts[i - 1].text) : undefined;
      if (hit) return hit;
      depth = 0;
    }
  }
  return null;
}

// ---- エラーの文 -----------------------------------------------------------------------------------

/** エラーの文の直し方（当てはまるものがなければ null）。Oracle の語（NVL・SYSDATE・ROWNUM など）は、その読み替えへ。 */
export function entryOfError(book: Book, message: string): Entry | null {
  for (const [re, id] of ERRORS) {
    const m = re.exec(message);
    if (!m) continue;
    const word = m[1] ? book.byKey.get(m[1].toUpperCase()) : undefined;
    // 値の数の間違いは、その関数の書き方へ。ほかは Oracle の語だけ（表や列の名前が、たまたま語と同じこともある）
    if (word && (word.chapter === "oracle" || id === "err_args" || (id === "err_table" && word.id === "recursive"))) return word;
    return book.byId.get(id) ?? null;
  }
  return null;
}
