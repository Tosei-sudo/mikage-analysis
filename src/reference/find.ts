// リファレンスの項目を引く（DOM なし）: 言葉で検索・カーソルの所の語（F1）・エラーの文。
import { ERRORS } from "./errors";
import { type Entry, type Lang, CHAPTERS } from "./types";

/** 引くための索引（本文を読んだときに 1 回作る）。 */
export interface Book {
  lang: Lang;
  items: Entry[];
  byId: Map<string, Entry>;
  /** 語（大文字）→ 項目。 */
  byKey: Map<string, Entry>;
}
export function bookOf(lang: Lang, items: Entry[]): Book {
  return { lang, items, byId: new Map(items.map((x) => [x.id, x])), byKey: new Map(items.flatMap((x) => (x.keys ?? []).map((k) => [k, x] as const))) };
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
export function grouped(lang: Lang, items: Entry[]): { chapter: Entry["chapter"]; name: string; groups: [string, Entry[]][] }[] {
  return CHAPTERS[lang].map(([chapter, name]) => {
    const groups = new Map<string, Entry[]>();
    for (const x of items) if (x.chapter === chapter) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
    return { chapter, name, groups: [...groups] };
  }).filter((c) => c.groups.length);
}

// ---- カーソルの所の語 -----------------------------------------------------------------------------

const PIECE: Record<Lang, RegExp> = {
  sql: /(?<comment>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<str>'(?:[^']|'')*'?|"(?:[^"]|"")*"?)|(?<word>:?[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*)|(?<num>\d[\d.]*)|(?<op>->>|->|\|\||<>|!=|<=|>=|[-+*/%=<>()])/gu,
  sparql: /(?<comment>#[^\n]*)|(?<str>"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(?<iri><[^<>"{}|^`\\\s]*>)|(?<param>[?$][\p{L}\p{N}_]+)|(?<name>(?:[\p{L}_][\p{L}\p{N}_-]*)?:(?:[\p{L}\p{N}_:.%-]*[\p{L}\p{N}_:%-])?)|(?<word>[\p{L}_][\p{L}\p{N}_]*)|(?<num>\d[\d.]*)|(?<op>\^\^|&&|\|\||!=|<=|>=|[-+*/|^!=<>;,.[\](){}])/gu,
};
interface Piece { at: number; end: number; text: string; kind: string }

/** カーソルの所の語の項目（2 語の GROUP BY なども。なければ、囲んでいる関数。どれもなければ null）。 */
export function entryAt(book: Book, text: string, caret: number): Entry | null {
  const parts = [...text.matchAll(PIECE[book.lang])].map((m): Piece => ({ at: m.index, end: m.index + m[0].length, text: m[0].toUpperCase(), kind: Object.keys(m.groups!).find((k) => m.groups![k] !== undefined)! }));
  const get = (...keys: string[]) => keys.map((k) => book.byKey.get(k)).find(Boolean) ?? null;
  // カーソルの右の語を先に（「|COUNT(」）、次に左の語（「COUNT|(」）
  const touch = parts.filter((p) => p.at <= caret && caret <= p.end && !["(", ")", "{", "}"].includes(p.text)).reverse();
  const near = (k: number) => (parts[k]?.kind === "word" ? parts[k].text : "");
  for (const p of touch) {
    const i = parts.indexOf(p);
    if (p.kind === "comment") return get(book.lang === "sql" ? "--" : "#");
    if (p.kind === "word" && p.text.startsWith(":")) return get(":");
    // 接頭辞つきの名前: 名前ごと（関係:上位・rdfs:label）→ 接頭辞（種類:）→ 決まった 1 件（地域:NA-1）
    if (p.kind === "name") return p.text.startsWith(":") ? book.byId.get("parameter") ?? null : get(p.text, p.text.replace(/:.*$/, ":"), "*:");
    if (p.kind !== "word" && p.kind !== "op") continue;
    if (book.lang === "sparql" && /^[-+*/]$/.test(p.text)) {
      // 計算の + - * / と、道の / + *、COUNT(*) と SELECT * は、前にあるもので分かれる
      const was = parts[i - 1];
      if (!was || was.text === "(") continue;
      if (was.kind === "word") return get(was.text);
      if (was.kind === "param" || was.kind === "num" || (was.text === ")" && was.end < p.at)) return get("-");
    }
    const hit = get(`${near(i - 1)} ${p.text}`, `${p.text} ${near(i + 1)}`, p.text, p.text.replace(/^([<>])=$/, "$1"));
    if (hit) return hit;
  }
  // 囲んでいる関数: 左へ、閉じていない「(」の前の語
  let depth = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    if (p.end > caret && !(p.text === "(" && p.at < caret)) continue;
    if (p.text === ")") depth++;
    else if (p.text === "(" && depth-- === 0) {
      const hit = parts[i - 1]?.kind === "word" || parts[i - 1]?.kind === "name" ? get(parts[i - 1].text) : null;
      if (hit) return hit;
      depth = 0;
    }
  }
  return touch.some((p) => p.kind === "param") ? get("?") : null;
}

// ---- エラーの文 -----------------------------------------------------------------------------------

/** エラーの文の直し方（当てはまるものがなければ null）。Oracle の語（NVL・SYSDATE・ROWNUM など）は、その読み替えへ。 */
export function entryOfError(book: Book, message: string): Entry | null {
  for (const [re, id] of ERRORS[book.lang]) {
    const m = re.exec(message);
    if (!m) continue;
    const word = m[1] ? book.byKey.get(m[1].toUpperCase()) : undefined;
    // 値の数の間違いは、その関数の書き方へ。ほかは Oracle の語だけ（表や列の名前が、たまたま語と同じこともある）
    if (word && (word.chapter === "oracle" || id === "err_args" || (id === "err_table" && word.id === "recursive"))) return word;
    return book.byId.get(id) ?? null;
  }
  return null;
}
