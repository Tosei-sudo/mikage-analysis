// クエリの履歴の中身: 実行した問い（SQL・SPARQL）のまとめ方・上限・検索・前後への移り方（画面なし）。結果の行は入れない。
// 残すのは MIKAGE（QGIS_SKYWATCH の mikage/core/query_history.py、この PC のプロファイル）。MIKAGE から開いていないときと、
// QGIS を閉じている間は、ここの added で同じようにまとめてページの中だけに持つ。

/** 問いと、もう一度同じに実行するのに要るもの。 */
export interface Query {
  lang: "sql" | "sparql";
  text: string;
  /** :名前 の値（SQL）。 */
  values: Record<string, string>;
  /** 問いに出る表の読み込み条件（表の名前 → Esri の WHERE）。 */
  conditions: Record<string, string>;
}

/** 実行した 1 回。 */
export interface Run extends Query {
  /** 実行を終えた時刻（ms）。 */
  at: number;
  seconds: number;
  /** 結果の行数（失敗は null）。 */
  rows: number | null;
  /** 失敗の理由（成功は ""）。 */
  error: string;
}

/** 履歴の 1 件（同じ問いの最後の 1 回と、実行した回数）。 */
export interface HistoryItem extends Run {
  /** MIKAGE の中の鍵（MIKAGE に残したものだけ）。 */
  key?: string;
  times: number;
  /** 固定（上に残し、上限で消さない）。 */
  pinned: boolean;
}

/** 固定していないものの上限（MIKAGE の MAX_ITEMS と同じ）。 */
export const MAX_ITEMS = 300;

const filled = (r: Record<string, string>) => Object.entries(r).filter(([, v]) => v !== "").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** 同じ問いか（文・値・読み込み条件が同じもの）。 */
export const keyOf = (x: Query): string => JSON.stringify([x.lang, x.text.trim(), filled(x.values), filled(x.conditions)]);

/** 実行した 1 回を足す（同じ問いは 1 件に。新しい順、固定していないものは MAX_ITEMS まで）。 */
export function added(items: HistoryItem[], run: Run): HistoryItem[] {
  const key = keyOf(run);
  const same = items.find((x) => keyOf(x) === key);
  const last = same && same.at > run.at ? same : run;
  const next: HistoryItem = {
    lang: run.lang, text: run.text.trim(), values: Object.fromEntries(filled(run.values)), conditions: Object.fromEntries(filled(run.conditions)),
    at: last.at, seconds: last.seconds, rows: last.rows, error: last.error,
    ...(same?.key ? { key: same.key } : {}), times: (same?.times ?? 0) + 1, pinned: same?.pinned ?? false,
  };
  let free = 0;
  return [next, ...items.filter((x) => x !== same)].sort((a, b) => b.at - a.at).filter((x) => x.pinned || ++free <= MAX_ITEMS);
}

/** 題: 問いの頭のコメントの 1 行（なければ ""）。 */
export function titleOf(text: string): string {
  return /^\s*(?:--|#)[ \t]*(\S.*)/.exec(text)?.[1].trim().slice(0, 80) ?? "";
}

/** 一覧に見せる問いの頭（題にしたコメントの行を除く。長い問いは途中まで）。 */
export function bodyOf(text: string, max = 400): string {
  const body = (titleOf(text) ? text.replace(/^\s*(?:--|#).*\n?/, "") : text).trim();
  return body.length > max ? `${body.slice(0, max)}…` : body;
}

const plain = (s: string) => s.normalize("NFKC").toLowerCase();

/** 検索の言葉（空白で区切り、すべて含むもの）に合うか。文・値・読み込み条件から。 */
export function matches(x: Query, words: string): boolean {
  const want = plain(words).split(/\s+/).filter(Boolean);
  if (!want.length) return true;
  const all = plain([x.text, ...filled(x.values).flat(), ...filled(x.conditions).flat()].join("\n"));
  return want.every((w) => all.includes(w));
}

// ---- 前後の履歴へ（入力欄の Alt+↑・↓） ------------------------------------------------------------

/** 履歴を呼び出しているところ。 */
export interface Place {
  /** 今の入力欄に出している履歴（keyOf）。 */
  key: string;
  /** 呼び出す前の入力（Alt+↓ で履歴の先まで戻ると出す）。 */
  draft: Query;
}

/** 呼び出した履歴のまま（書き換えていない）か。 */
const still = (place: Place | null, now: Query): place is Place => place !== null && place.draft.lang === now.lang && place.key === keyOf(now);

/** 履歴の 1 件を呼び出したときの場所（書きかけの入力を覚える。続けて呼び出す間は、はじめの入力のまま）。 */
export const placeAt = (place: Place | null, now: Query, to: Query): Place => ({ key: keyOf(to), draft: still(place, now) ? place.draft : now });

/** 1 つ前（back）・1 つ後の履歴。入力欄に出すものと、その場所。動けなければ null。同じ言語（SQL・SPARQL）の中だけ。 */
export function step(items: HistoryItem[], place: Place | null, now: Query, back: boolean): { to: Query; place: Place | null } | null {
  const list = items.filter((x) => x.lang === now.lang).sort((a, b) => b.at - a.at);
  const on = still(place, now);
  const here = list.findIndex((x) => keyOf(x) === keyOf(now));
  if (back) {
    // 書きかけなら、いちばん新しいものから。実行したばかりの問いのままなら、その前から
    const to = list[on || here === 0 ? here + 1 : 0];
    return to ? { to, place: placeAt(place, now, to) } : null;
  }
  if (!on) return null;
  return here > 0 ? { to: list[here - 1], place: { ...place, key: keyOf(list[here - 1]) } } : { to: place.draft, place: null };
}
