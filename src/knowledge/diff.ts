// 2 つの版の違い（DOM なし）: 本文を行に直して比べ、似た行どうしは言葉ごとに比べる。題名・種類などは別に並べる。
import { type Block, type Run, wordsIn } from "./markdown";

export interface Line { kind: "heading" | "text" | "item" | "row" | "figure" | "rule"; text: string; indent: number; id?: string }
export interface Part { text: string; how: "same" | "add" | "del" }
export type Row =
  | { how: "same" | "add" | "del" | "change"; line: Line; parts: Part[] }
  /** 変わっていない行の省略。 */
  | { how: "skip"; count: number };

/** まとまり → 比べる行。 */
export function linesOf(blocks: Block[], indent = 0): Line[] {
  const one = (kind: Line["kind"], text: string, more = 0, id?: string): Line => ({ kind, text, indent: indent + more, ...(id ? { id } : {}) });
  const each = (kind: Line["kind"], text: Run[], mark = "", more = 0) => wordsIn(text).split("\n").map((t, i) => one(kind, i ? t : mark + t, more));
  return blocks.flatMap((b): Line[] => {
    switch (b.type) {
      case "heading": return [one("heading", wordsIn(b.text))];
      case "paragraph": return each("text", b.text);
      case "rule": return [one("rule", "（区切り線）")];
      case "list":
        return b.items.flatMap((x, n) => [...each("item", x.text, b.ordered ? `${n + 1}. ` : "・"), ...(x.items ?? []).flatMap((y, k) => each("item", y.text, x.ordered ? `${k + 1}. ` : "・", 1))]);
      case "table": return [b.head, ...b.rows].map((r) => one("row", r.map((c) => wordsIn(c).replace(/\s*\n\s*/g, " ")).join(" ｜ ")));
      case "note": return [one("text", b.tone === "warning" ? "［間違えやすいこと］" : "［知っておくこと］"), ...linesOf(b.blocks, indent + 1)];
      case "figures": return b.items.map((x) => one("figure", x.caption || "（説明なし）", 0, x.id));
    }
  });
}

/** 並びの共通部分（同じものの組の位置）。 */
function common<T>(a: T[], b: T[], same: (x: T, y: T) => boolean): [number, number][] {
  let from = 0;
  while (from < a.length && from < b.length && same(a[from], b[from])) from++;
  let end = 0;
  while (end < a.length - from && end < b.length - from && same(a[a.length - 1 - end], b[b.length - 1 - end])) end++;
  const n = a.length - from - end;
  const m = b.length - from - end;
  const best = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i][j] = same(a[from + i], b[from + j]) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  const out: [number, number][] = Array.from({ length: from }, (_, i) => [i, i]);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (same(a[from + i], b[from + j])) out.push([from + i++, from + j++]);
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  for (let k = end; k > 0; k--) out.push([a.length - k, b.length - k]);
  return out;
}

const cutter = new Intl.Segmenter("ja", { granularity: "word" });
const wordsOf = (text: string): string[] => [...cutter.segment(text)].map((x) => x.segment);

/** 2 つの文を言葉ごとに比べる。 */
export function partsOf(before: string, after: string): Part[] {
  const a = wordsOf(before);
  const b = wordsOf(after);
  const out: Part[] = [];
  const put = (how: Part["how"], text: string) => {
    if (!text) return;
    const last = out.at(-1);
    if (last?.how === how) last.text += text;
    else out.push({ text, how });
  };
  let i = 0;
  let j = 0;
  for (const [x, y] of [...common(a, b, (p, q) => p === q), [a.length, b.length] as [number, number]]) {
    put("del", a.slice(i, x).join(""));
    put("add", b.slice(j, y).join(""));
    put("same", a[x] ?? "");
    i = x + 1;
    j = y + 1;
  }
  return out;
}
/** 同じ文字の割合（0〜1）。 */
const alike = (parts: Part[]): number => {
  const size = (how: Part["how"]) => parts.reduce((n, p) => n + (p.how === how ? p.text.trim().length : 0), 0);
  const kept = size("same") * 2;
  return kept / Math.max(1, kept + size("add") + size("del"));
};

const equal = (x: Line, y: Line): boolean => x.kind === y.kind && x.text === y.text && x.indent === y.indent && x.id === y.id;
/** 本文の違い（near: 変わった所の前後に残す行の数。ほかの変わらない行は省略）。 */
export function rowsOf(before: Block[], after: Block[], near = 1): Row[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const all: Exclude<Row, { how: "skip" }>[] = [];
  const whole = (how: "add" | "del", line: Line) => all.push({ how, line, parts: [{ text: line.text, how }] });
  let i = 0;
  let j = 0;
  for (const [x, y] of [...common(a, b, equal), [a.length, b.length] as [number, number]]) {
    // 間の行: 似た行どうしを順に組にする
    while (i < x || j < y) {
      if (i < x && j < y) {
        const at = b.slice(j, y).findIndex((l) => l.kind === a[i].kind && (l.id ? l.id === a[i].id : alike(partsOf(a[i].text, l.text)) >= 0.5));
        if (at >= 0) {
          for (let n = 0; n < at; n++) whole("add", b[j++]);
          all.push({ how: "change", line: b[j], parts: partsOf(a[i++].text, b[j++].text) });
          continue;
        }
      }
      if (i < x) whole("del", a[i++]);
      else whole("add", b[j++]);
    }
    if (x < a.length) all.push({ how: "same", line: b[y], parts: [{ text: b[y].text, how: "same" }] });
    i = x + 1;
    j = y + 1;
  }
  const show = all.map((r, n) => r.how !== "same" || all.slice(Math.max(0, n - near), n + near + 1).some((x) => x.how !== "same"));
  const out: Row[] = [];
  all.forEach((r, n) => {
    const last = out.at(-1);
    if (show[n]) out.push(r);
    else if (last?.how === "skip") last.count++;
    else out.push({ how: "skip", count: 1 });
  });
  // 1 行だけの省略は、そのまま出す
  let n = 0;
  return out.map((r) => {
    if (r.how !== "skip") { n++; return r; }
    const at = n;
    n += r.count;
    return r.count === 1 ? all[at] : r;
  });
}
export const changed = (rows: Row[]): boolean => rows.some((r) => r.how !== "same" && r.how !== "skip");
