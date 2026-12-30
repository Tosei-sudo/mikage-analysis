// 手で直すもの（DOM・窓口なし）: 統合する分類の名前か分類 ID が、書いた SQL・式・設定に出てくるダッシュボードと共通の指標。MIKAGE は書き換えない。
// 見るのは SQL の '…' の中（列の名前・コメントは見ない）と、SPARQL・式・設定の文字。ほかの分類の名前の一部（「貨物船」の中の「貨物」）は数えない。
import type { Board } from "../dash/impact";
import { KIND_LABEL, type Layout, type Panel } from "../dash/model";
import { KIND_WORD, type SharedItem } from "../dash/shared";
import { spans } from "../sql/text";
import type { ClassRow } from "./api";
import { keyOf, leafOf, pathOf, shown } from "./model";

/** 出てくるダッシュボードか共通の指標（board がなければ共通の指標・共通のデータ）。 */
export interface Use { board?: Board; shared?: SharedItem; places: string[]; names: string[] }

/** なくなる名前: 統合する分類（id は分かるときだけ）。 */
export interface Gone { name: string; id?: string }

const WORD = /[\p{L}\p{N}ー]/u;
/** 道筋の区切りの書き方（「船舶>貨物」「船舶 › 貨物」）をそろえる。 */
const plain = (text: string): string => text.replace(/\s*[>＞›]\s*/g, " > ");

/** 文字の中の、なくなる名前（画面での言い方）を探すもの。after: 残す分類の名前。classes: 今の分類（長い名前の一部を除くため）。 */
export function finderOf(gone: readonly Gone[], after: string, classes: readonly ClassRow[]): (text: string) => string[] {
  const kept = leafOf(after);
  // 名前だけで書いたものは、残す分類と同じ名前なら、そのままで今までどおり
  const needles = [...new Set(gone.flatMap((g) => [g.name, ...(leafOf(g.name) === kept ? [] : [leafOf(g.name)]), ...(g.id ? [g.id] : [])]))].sort((a, b) => b.length - a.length);
  const under = (name: string): boolean => gone.some((g) => name === g.name || name.startsWith(`${g.name} > `));
  const others = [...new Set(classes.flatMap((c) => (under(keyOf(c.path)) ? [] : [keyOf(c.path), c.path.at(-1)!, ...c.aliases])))]
    .flatMap((name) => needles.flatMap((x) => (name !== x && name.includes(x) ? [{ name, needle: x, at: name.indexOf(x) }] : [])));
  const ids = new Set(gone.map((g) => g.id));
  const own = (text: string, needle: string, at: number): boolean => {
    const [before, next] = [text[at - 1] ?? "", text[at + needle.length] ?? ""];
    return !WORD.test(before) && !WORD.test(next) && !others.some((o) => o.needle === needle && at >= o.at && text.startsWith(o.name, at - o.at));
  };
  return (raw) => {
    if (!raw) return [];
    const text = plain(raw);
    const found = needles.filter((x) => {
      for (let at = text.indexOf(x); at >= 0; at = text.indexOf(x, at + 1)) if (own(text, x, at)) return true;
      return false;
    });
    // 道筋で見つかったら、その終わりの名前は重ねて言わない
    return found.filter((x) => !found.some((y) => y !== x && pathOf(y).length > 1 && leafOf(y) === x)).map((x) => (ids.has(x) ? "分類 ID" : shown(x)));
  };
}

/** SQL の文字列の中だけ（引用符が閉じていなければ全部）。 */
const strings = (sql: string): string => spans(sql)?.filter(([kind]) => kind === "str").map(([, v]) => v).join("\n") ?? sql;
const codeOf = (x: { lang: "sql" | "sparql"; text: string }): string => (x.lang === "sql" ? strings(x.text) : x.text);

/** 見なくてよいところ（題・説明・本文などの文章と、問い・式。問いと式は別に見る）。 */
const SKIP = new Set(["title", "note", "body", "empty", "text", "script", "layers"]);
/** 設定の中の文字すべて（色を値ごとに決める表などの鍵も）。 */
function* settings(v: unknown): Generator<string> {
  if (typeof v === "string") yield v;
  else if (Array.isArray(v)) for (const x of v) yield* settings(x);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (!SKIP.has(k)) { yield k; yield* settings(x); }
}

type Told = [place: string, text: string];
const titleOf = (p: Panel): string => (p.title.trim() ? `パネル「${p.title.trim()}」` : `${KIND_LABEL[p.kind]}（題なし）`);
function* panelTexts(p: Panel): Generator<Told> {
  const at = titleOf(p);
  yield [`${at}の SQL`, codeOf(p)];
  yield [`${at}の式`, p.script];
  yield [`${at}の設定`, [...settings(p)].join("\n")];
  for (const l of p.layers ?? []) {
    yield [`${at}のレイヤー「${l.title}」`, `${codeOf(l)}\n${[...settings(l)].join("\n")}`];
  }
}
/** ダッシュボードの、名前が書いてありうるところ（共通の指標・共通のデータの控えは除く: 直すのは元の定義）。 */
function* layoutTexts(l: Layout): Generator<Told> {
  for (const d of l.data) if (!d.shared) yield [`データ「${d.name}」の SQL`, codeOf(d)];
  for (const m of l.metrics ?? []) if (!m.shared) yield [`指標「${m.name}」の式`, strings(m.expr)];
  for (const p of l.panels) yield* panelTexts(p);
  for (const p of l.params) yield [`共通の条件「${p.name}」のはじめの値`, p.value];
  for (const b of l.bookmarks ?? []) yield [`条件の組「${b.name}」`, [...settings({ values: b.values, sels: b.sels })].join("\n")];
}

function useOf(texts: Iterable<Told>, find: (text: string) => string[]): Pick<Use, "places" | "names"> | null {
  const places = new Set<string>();
  const names = new Set<string>();
  for (const [place, text] of texts) {
    const got = find(text);
    if (got.length) places.add(place);
    for (const x of got) names.add(x);
  }
  return places.size ? { places: [...places], names: [...names] } : null;
}

/** 名前が出てくるもの（共通の指標が先。廃止した定義は除く）。 */
export function usesOf(boards: readonly Board[], shared: readonly SharedItem[], find: (text: string) => string[]): Use[] {
  const out: Use[] = [];
  for (const x of shared) {
    const use = x.retired ? null : useOf([[KIND_WORD[x.kind], strings(x.text)]], find);
    if (use) out.push({ shared: x, ...use });
  }
  for (const board of boards) {
    const use = useOf(layoutTexts(board.layout), find);
    if (use) out.push({ board, ...use });
  }
  return out;
}
