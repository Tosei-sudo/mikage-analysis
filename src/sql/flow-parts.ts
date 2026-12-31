// 「組み立て」の部品のうち、2026-12-28 に足した 10 個（tsudo「WebのSQLをDnDで組み立てるパーツを強化したい」）: はじめの設定・見立て・結果の列・SQL・カードの 1 行・ファイルの読み取り。DOM なし。
import { AGGREGATES, type Figure, figureName } from "./builder";
import { type TimeBin, binLabel, binOrder, binSql } from "./bins";
import { type Column, col } from "./engine";
import {
  type Added, type Base, type Grouped, type How, type Key, type NodeOf, type PartKind, type Tools, type What, DAY, binOf, figureOf, find, fresh, groupName, groupedOf, keysOf, nextDay,
  objs, oneOf, pickedList, probed, q, ruleOf, ruleSql, str, texts, typeOf, waiting,
} from "./flow-base";
import { SHAPE, spans, sqlQuote, tokName } from "./text";

type Settings<K extends PartKind> = Omit<NodeOf<K>, keyof Base>;
interface Part<K extends PartKind> {
  make: () => Settings<K>;
  /** 線をつないだとき: まだ決めていない列を見立てる（変えるものだけ）。 */
  guess?: (n: NodeOf<K>, t: Tools) => Partial<Settings<K>>;
  columns: (n: NodeOf<K>, t: Tools) => Column[];
  body: (n: NodeOf<K>, t: Tools) => string;
  summary: (n: NodeOf<K>, t: Tools) => string;
  read: (v: Record<string, unknown>) => Settings<K>;
}

const COUNT: Figure = { function: "count", column: "", name: "" };
const num = (name: string) => col(name, "REAL");
const plus = (list: Column[], ...names: string[]) => names.reduce((l, x) => [...l, num(fresh(l, x))], list);

// ---- 日時の列の見立て ----------------------------------------------------------------------------------

/** その行の日時らしい役割（撮像日時・開始…）。登録・更新の日時は最後。 */
const TIMES = ["acquired", "imageTime", "passTime", "plannedAt", "start", "time", "date", "reportedAt", "detectedAt", "at"];
const STAMPS = /^(created|updated|deleted|registered|systemRegistered|sentAt|editedAt)$/;
/** 行の日時の列（撮像日時・開始など。なければ ""）。 */
export function mainTime(cols: Column[]): string {
  const dates = cols.filter((c) => c.date);
  for (const role of TIMES) { const c = dates.find((x) => x.role === role); if (c) return c.name; }
  return (dates.find((c) => !STAMPS.test(c.role ?? "") && !/CREATED|UPDATED|EDITED|REGISTERED/i.test(c.name)) ?? dates[0])?.name ?? "";
}

// ---- 右の相手（ある・ない／まわりを集計） --------------------------------------------------------------

interface Match { how: How; keys: Key[]; km: string }
const kmOf = (km: string, t: Tools): number => (Number(km) > 0 ? Number(km) : t.fail("距離（km）は 0 より大きい数で入力"));
const keyed = (keys: Key[]) => keys.filter((k) => k.left && k.right);
const keySql = (keys: Key[], t: Tools, a = "a", b = "b") => keyed(keys).map((k) => `${a}.${t.known(t.cols("left"), k.left)} = ${b}.${t.known(t.cols("right"), k.right)}`);
function matchSql(n: Match, t: Tools): string {
  if (n.how === "key") return keySql(n.keys, t).join(" AND ") || t.fail("結合する列を選択");
  t.placed("left", "左");
  t.placed("right", "右");
  return n.how === "intersects" ? `ST_INTERSECTS(a.${SHAPE}, b.${SHAPE})` : `ST_NEAR(a.${SHAPE}, b.${SHAPE}, ${kmOf(n.km, t)})`;
}
const keyText = (keys: Key[]) => keyed(keys).map((k) => (k.left === k.right ? k.left : `${k.left} ＝ ${k.right}`)).join("、");
const matchText = (n: Match) => (n.how === "key" ? keyText(n.keys) || "結合する列なし" : n.how === "intersects" ? "重なる" : `${n.km} km 以内`);
const matchOf = (v: Record<string, unknown>): Match => ({ how: oneOf(v.how, ["key", "intersects", "near"], "key"), keys: keysOf(v.keys), km: str(v.km, "10") });

// ---- 集計の列 ------------------------------------------------------------------------------------------

/** 集計の列の名前（taken と重ならない）。 */
function figureNames(figures: Figure[], taken: string[]): string[] {
  const names = [...taken];
  return figures.map((f) => { const name = fresh(names.map((x) => col(x)), figureName({ ...f, column: f.column ? `t0.${f.column}` : "" })); names.push(name); return name; });
}
const figureCols = (figures: Figure[], names: string[], cols: Column[]) =>
  figures.map((f, i) => ({ ...(f.function === "min" || f.function === "max" ? find(cols, f.column) ?? col("") : num("")), name: names[i], oid: false }));
/** 集計の式。one: 件数を数える列（LEFT JOIN の右で、行がなければ空の列）。 */
function figureSql(f: Figure, cols: Column[], t: Tools, alias = "", one = "*"): string {
  if (f.function === "count") return `COUNT(${one})`;
  if (!f.column) return t.fail(`「${AGGREGATES[f.function][0]}」の列を選択`);
  return AGGREGATES[f.function][1].replace("{c}", alias + t.known(cols, f.column));
}
/** 行がないとき 0 になる集計（ほかは空）。 */
const zero = (f: Figure) => f.function === "count" || f.function === "countDistinct" || f.function === "sum";

const groupedCols = (list: Grouped[], cols: Column[]): Column[] => list.flatMap((g) => { const x = find(cols, g.column); return x ? [{ ...x, name: groupName(g), oid: false, date: x.date && !g.bin }] : []; });
const binned = (x: string, bin: TimeBin) => (bin ? binSql(x, bin) : x);

// ---- 前後・累計・順位 ----------------------------------------------------------------------------------

/** 足す列: 名前・値の列がいるか（own: なければ並びの列）・n の意味。 */
export const WHATS: Record<What, { label: string; column?: "own" | "must"; n?: string; sorted: boolean }> = {
  prev: { label: "前の行の値", column: "own", n: "行前", sorted: true },
  next: { label: "次の行の値", column: "own", n: "行後", sorted: true },
  diff: { label: "前の行との差（日時は日数）", column: "own", sorted: true },
  number: { label: "通し番号（何番目か）", sorted: true },
  rank: { label: "順位（同じ値は同じ順位）", sorted: true },
  running: { label: "累計", column: "must", sorted: true },
  moving: { label: "移動平均", column: "must", n: "行の平均", sorted: true },
  share: { label: "まとまりの中の割合（%）", column: "must", sorted: false },
  size: { label: "まとまりの行数", sorted: false },
};
const valueOf = (a: Added, n: NodeOf<"window">) => a.column || (WHATS[a.what].column === "own" ? n.order : "");
const rowsOf = (a: Added, least: number) => Math.max(least, Math.trunc(Number(a.n)) || (a.what === "moving" ? 3 : 1));
function addedName(a: Added, n: NodeOf<"window">, cols: Column[]): string {
  if (a.name.trim()) return a.name.trim();
  const c = valueOf(a, n);
  switch (a.what) {
    case "prev": return rowsOf(a, 1) > 1 ? `${rowsOf(a, 1)}行前の${c}` : `前の${c}`;
    case "next": return rowsOf(a, 1) > 1 ? `${rowsOf(a, 1)}行後の${c}` : `次の${c}`;
    case "diff": return find(cols, c)?.date ? "前からの日数" : `${c}の差`;
    case "number": return "何番目";
    case "rank": return "順位";
    case "running": return `${c}の累計`;
    case "moving": return `${c}の移動平均`;
    case "share": return `${c}の割合`;
    case "size": return "まとまりの行数";
  }
}
const addedNames = (n: NodeOf<"window">, cols: Column[]) => {
  const all = [...cols];
  return n.adds.map((a) => { const name = fresh(all, addedName(a, n, cols)); all.push(col(name)); return name; });
};

// ---- 抜けた日を埋める ----------------------------------------------------------------------------------

const STEP = { day: "+1 day", week: "+7 days", month: "+1 month" } as const;
export const FILL_BINS = Object.keys(STEP) as (keyof typeof STEP)[];
/** 幅の始めの値（binSql と同じ形）。 */
function startOf(day: string, bin: keyof typeof STEP): string {
  if (bin === "month") return day.slice(0, 7);
  if (bin === "day") return day;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return new Date(ms - ((new Date(ms).getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
}
const dayOf = (v: string, t: Tools): string => {
  const d = v.trim();
  return !d || (DAY.test(d) && Number.isFinite(Date.parse(d)) && Date.parse(d) >= Date.UTC(1800, 0, 1)) ? d : t.fail("期間は 2026-12-01 の形の日付で入力");
};

// ---- SQL を書く ----------------------------------------------------------------------------------------

export const inputName = (i: number) => `入力${i + 1}`;
/** 書いた SQL の「入力1」などを、つながる部品の名前に。文が 1 つの SELECT でなければ、直すところ。 */
function codeSql(sql: string, t: Tools): string {
  const text = sql.trim().replace(/(;\s*)+$/, "").trimEnd();
  if (!text) return t.fail("SELECT を入力");
  const toks = spans(text);
  if (!toks?.length) return t.fail("引用符の閉じ忘れ");
  if (!["SELECT", "WITH", "VALUES"].includes(toks[0][1].toUpperCase())) t.fail("SELECT か WITH で開始");
  let depth = 0;
  for (const [kind, v] of toks) {
    if (kind !== "punct") continue;
    if (v === ";") t.fail("記述可能な文は 1 つ（途中の ; を削除）");
    depth += v === "(" ? 1 : v === ")" ? -1 : 0;
    if (depth < 0) break;
  }
  if (depth) t.fail("括弧の数が不一致");
  const list = t.inputs();
  let out = text;
  for (const [kind, v, from, to] of [...toks].reverse()) {
    // 日本語入力のまま打った「入力１」も
    const at = kind === "word" || kind === "qid" ? /^入力(\d+)$/.exec(tokName(kind, v).normalize("NFKC")) : null;
    if (!at) continue;
    const hit = list[Number(at[1]) - 1] ?? t.fail(`${at[0]} に接続する線なし（線は ${list.length} 本）`);
    out = out.slice(0, from) + q(hit.name) + out.slice(to);
  }
  return out;
}
const codeColumns = (n: NodeOf<"code">, t: Tools): Column[] | string | null => {
  let sql: string;
  try { sql = codeSql(n.sql, t); } catch { return null; } // 直すところは body で出す
  return probed(sql, t.inputs());
};

/** 上の分類も選んであるものを除く。 */
const topPaths = (paths: string[]) => paths.filter((p) => !paths.some((x) => p.startsWith(`${x} > `)));

// ---- 時刻で結合 ----------------------------------------------------------------------------------------

/** 左の行 o の、相手の時刻の範囲（start〜end）と、時刻の列（own は左の時刻か期間の始め、at は右の時刻、ends は幅を足す前の終わり）。 */
function timeEdges(n: NodeOf<"time">, t: Tools) {
  const within = n.how === "within";
  if (within && !(n.left && n.end)) t.fail("左の期間の列（開始と終了）を選択");
  if (!n.left) t.fail("左の時刻の列を選択");
  if (!n.right) t.fail("右の時刻の列を選択");
  const width = Number(n.n.trim() || "0");
  if (within ? !(width >= 0) : !(width > 0)) t.fail(`前後の幅は${within ? " 0 以上の" : " 0 より大きい"}数で入力`);
  const own = t.known(t.cols("left"), n.left);
  const last = within ? t.known(t.cols("left"), n.end) : "";
  const moved = (x: string, sign: "-" | "+", still: boolean) => (width && !still ? `DATETIME(${x}, '${sign}${width} ${n.unit}')` : x);
  // 終わりが空の期間は、今まで
  const ends = (o: string) => (within ? `COALESCE(${o}.${last}, NOW())` : `${o}.${own}`);
  return {
    own, at: t.known(t.cols("right"), n.right), ends,
    start: (o: string) => moved(`${o}.${own}`, "-", !within && n.side === "after"),
    end: (o: string) => moved(ends(o), "+", !within && n.side === "before"),
  };
}
function timePlace(n: NodeOf<"time">, t: Tools, o: string): string[] {
  if (!n.place) return [];
  t.placed("left", "左");
  t.placed("right", "右");
  return [n.place === "near" ? `ST_NEAR(a.${SHAPE}, ${o}.${SHAPE}, ${kmOf(n.km, t)})` : `ST_INTERSECTS(a.${SHAPE}, ${o}.${SHAPE})`];
}
/** 最後に足す列（期間に入るもので前後の幅がなければ、なし）。 */
const timeName = (n: NodeOf<"time">) => (n.how === "within" ? (Number(n.n) > 0 ? "いつ" : "") : n.unit === "days" ? "差の日数" : "差の時間");

// ---- 部品 ----------------------------------------------------------------------------------------------

export const PARTS: { [K in PartKind]: Part<K> } = {
  exists: {
    make: () => ({ kind: "exists", not: false, how: "key", keys: [], km: "10" }),
    columns: (_n, t) => t.cols("left"),
    body(n, t) {
      const [a, b] = [t.from("left"), t.from("right")];
      return `SELECT *\nFROM ${a} AS a\nWHERE ${n.not ? "NOT " : ""}EXISTS (\n  SELECT 1\n  FROM ${b} AS b\n  WHERE ${matchSql(n, t)})`;
    },
    summary: (n) => `右に相手の${n.not ? "ない" : "ある"}行（${matchText(n)}）`,
    read: (v) => ({ kind: "exists", not: v.not === true, ...matchOf(v) }),
  },

  time: {
    make: () => ({ kind: "time", how: "nearest", left: "", end: "", right: "", n: "1", unit: "days", side: "both", place: "", km: "10", keys: [], type: "left", columns: null }),
    guess(n, t) {
      const [left, right] = [t.cols("left"), t.cols("right")];
      if (n.left || !left.length) return n.right ? {} : { right: mainTime(right) };
      const role = (r: string) => left.find((c) => c.date && c.role === r)?.name;
      const [start, end] = [role("start"), role("end")];
      return { ...(start && end ? { how: "within" as const, left: start, end, n: "" } : { left: mainTime(left) }), ...(n.right ? {} : { right: mainTime(right) }) };
    },
    columns(n, t) {
      const [left, right] = [t.cols("left"), t.cols("right")];
      const list = [...left, ...t.picked().map((p) => ({ ...find(right, p.name)!, name: p.as, oid: false }))];
      const more = timeName(n);
      return more ? [...list, { ...num(fresh(list, more)), ...(n.how === "within" ? { type: "TEXT" as const } : {}) }] : list;
    },
    body(n, t) {
      const [a, b] = [t.from("left"), t.from("right")];
      const [left, right] = [t.cols("left"), t.cols("right")];
      const { own, at, start, ends, end } = timeEdges(n, t);
      /** 右の行 o が、左の行 a の相手か。はじめの 2 つは、左の全体の期間（右の表は、この間だけを ArcGIS から読む）。 */
      const match = (o: string) => [
        `${o}.${at} >= (SELECT MIN(${start("c")}) FROM ${a} AS c)`, `${o}.${at} <= (SELECT MAX(${end("c")}) FROM ${a} AS c)`,
        `${o}.${at} >= ${start("a")}`, `${o}.${at} <= ${end("a")}`, ...keySql(n.keys, t, "a", o), ...timePlace(n, t, o),
      ];
      const last = timeName(n);
      const list = [...left, ...t.picked().map((p) => col(p.as))];
      const value = n.how === "within"
        ? `CASE WHEN b.${at} < a.${own} THEN '前' WHEN b.${at} > ${ends("a")} THEN '後' WHEN b.${at} IS NOT NULL THEN '期間中' END`
        : `ROUND(${n.unit === "days" ? "DAYS_BETWEEN" : "HOURS_BETWEEN"}(a.${own}, b.${at}), 1)`;
      const head = `SELECT a.*${t.extra()}${last ? `,\n       ${value} AS ${q(fresh(list, last))}` : ""}\nFROM ${a} AS a\n${n.type === "left" ? "LEFT JOIN" : "JOIN"} ${b} AS b ON `;
      if (n.how !== "nearest") return head + match("b").join("\n  AND ");
      const id = right.find((x) => x.role === "id" || x.oid);
      if (!id) return t.fail("右の表に ID の列なし（「列を選択」で ID を残す）");
      return `${head}b.${q(id.name)} = (\n  SELECT x.${q(id.name)}\n  FROM ${b} AS x\n  WHERE ${match("x").join("\n    AND ")}\n  ORDER BY ABS(JULIANDAY(x.${at}) - JULIANDAY(a.${own})), x.${q(id.name)}\n  LIMIT 1)`;
    },
    summary(n) {
      const width = Number(n.n) > 0 ? `${n.n} ${n.unit === "days" ? "日" : "時間"}` : "";
      const side = n.side === "before" ? "前" : n.side === "after" ? "後" : "前後";
      const place = n.place === "intersects" ? "・重なる" : n.place === "near" ? `・${n.km} km 以内` : "";
      const keys = keyText(n.keys);
      return `${n.how === "within" ? `期間内${width ? `（前後 ${width}を含む）` : ""}` : n.how === "around" ? `${side} ${width}` : `最も近い（${side} ${width}）`}${place}${keys ? `・${keys}` : ""}`;
    },
    read: (v) => ({
      kind: "time", how: oneOf(v.how, ["within", "around", "nearest"], "nearest"), left: str(v.left), end: str(v.end), right: str(v.right), n: str(v.n, "1"), unit: oneOf(v.unit, ["hours", "days"], "days"),
      side: oneOf(v.side, ["both", "before", "after"], "both"), place: oneOf(v.place, ["", "intersects", "near"], ""), km: str(v.km, "10"), keys: keysOf(v.keys), type: typeOf(v.type), columns: pickedList(v.columns),
    }),
  },

  around: {
    make: () => ({ kind: "around", how: "intersects", keys: [], km: "10", figures: [COUNT] }),
    columns(n, t) {
      const [left, right] = [t.cols("left"), t.cols("right")];
      return [...left, ...figureCols(n.figures, figureNames(n.figures, left.map((c) => c.name)), right)];
    },
    body(n, t) {
      const [a, b] = [t.from("left"), t.from("right")];
      const [left, right] = [t.cols("left"), t.cols("right")];
      if (!n.figures.length) t.fail("付ける列を追加");
      const on = matchSql(n, t);
      const one = `b.${n.how === "key" ? t.known(right, keyed(n.keys)[0].right) : SHAPE}`;
      const names = figureNames(n.figures, left.map((c) => c.name));
      const figures = n.figures.map((f, i) => `${figureSql(f, right, t, "b.", one)} AS ${q(names[i])}`).join(", ");
      const by = t.unique("left");
      if (by) return `SELECT a.*, ${figures}\nFROM ${a} AS a\nLEFT JOIN ${b} AS b ON ${on}\nGROUP BY ${by.map((x) => `a.${q(x)}`).join(", ")}`;
      // 左の行を 1 つに決める列がない: 行に番号を付けてまとめる
      const row = fresh(left, "行番号");
      return `SELECT ${left.map((c) => `a.${q(c.name)}`).join(", ")}, ${figures}\nFROM (SELECT *, ROW_NUMBER() OVER () AS ${q(row)} FROM ${a}) AS a\nLEFT JOIN ${b} AS b ON ${on}\nGROUP BY a.${q(row)}`;
    },
    summary: (n, t) => `${matchText(n)} → ${figureNames(n.figures, t.cols("left").map((c) => c.name)).join("・") || "集計なし"}`,
    read: (v) => ({ kind: "around", ...matchOf({ how: "intersects", ...v }), figures: objs(v.figures).map(figureOf) }),
  },

  class: {
    make: () => ({ kind: "class", column: "", paths: [] }),
    guess: (n, t) => (n.column ? {} : { column: (t.cols().find((c) => c.role === "kind") ?? find(t.cols(), "KIND") ?? find(t.cols(), "PATH"))?.name ?? "" }),
    columns: (_n, t) => t.cols(),
    body(n, t) {
      const from = t.from();
      if (!n.paths.length) return `SELECT *\nFROM ${from}`;
      const c = n.column ? t.known(t.cols(), n.column) : t.fail("分類の列を選択");
      return `SELECT *\nFROM ${from}\nWHERE ${topPaths(n.paths).flatMap((p) => [`${c} = ${sqlQuote(p)}`, ruleSql({ column: n.column, op: "starts", value: `${p} >` }, t.cols())]).join("\n   OR ")}`;
    },
    summary: (n) => (n.paths.length ? `${topPaths(n.paths).join("、")} と下` : "すべての分類"),
    read: (v) => ({ kind: "class", column: str(v.column), paths: texts(v.paths) }),
  },

  window: {
    make: () => ({ kind: "window", by: [], order: "", desc: false, adds: [{ what: "number", column: "", n: "", name: "" }] }),
    guess: (n, t) => (n.order ? {} : { order: mainTime(t.cols()) }),
    columns(n, t) {
      const cols = t.cols();
      const names = addedNames(n, cols);
      return [...cols, ...n.adds.map((a, i) => {
        const x = find(cols, valueOf(a, n));
        return (a.what === "prev" || a.what === "next") && x ? { ...x, name: names[i], oid: false, role: "" } : num(names[i]);
      })];
    },
    body(n, t) {
      const from = t.from();
      const cols = t.cols();
      if (!n.adds.length) return `SELECT *\nFROM ${from}`;
      if (!n.order && n.adds.some((a) => WHATS[a.what].sorted)) t.fail("並び順の列を選択");
      const by = n.by.map((x) => t.known(cols, x)).join(", ");
      const part = by ? `PARTITION BY ${by}` : "";
      const order = n.order ? `${t.known(cols, n.order)}${n.desc ? " DESC" : ""}` : "";
      t.once([...cols.map((c) => c.name), ...n.adds.map((a) => a.name.trim()).filter(Boolean)]);
      const names = addedNames(n, cols);
      const sql = (a: Added): string => {
        const c = valueOf(a, n);
        const x = WHATS[a.what].column ? (c ? t.known(cols, c) : t.fail(`「${WHATS[a.what].label.replace(/（.*$/, "")}」の列を選択`)) : "";
        switch (a.what) {
          case "prev": return `LAG(${x}${rowsOf(a, 1) > 1 ? `, ${rowsOf(a, 1)}` : ""}) OVER w`;
          case "next": return `LEAD(${x}${rowsOf(a, 1) > 1 ? `, ${rowsOf(a, 1)}` : ""}) OVER w`;
          case "diff": return find(cols, c)?.date ? `ROUND(DAYS_BETWEEN(LAG(${x}) OVER w, ${x}), 1)` : `${x} - LAG(${x}) OVER w`;
          case "number": return "ROW_NUMBER() OVER w";
          case "rank": return "RANK() OVER w";
          case "running": return `SUM(${x}) OVER (w ROWS UNBOUNDED PRECEDING)`;
          case "moving": return `AVG(${x}) OVER (w ROWS ${rowsOf(a, 2) - 1} PRECEDING)`;
          case "share": return `ROUND(100.0 * ${x} / SUM(${x}) OVER (${part}), 1)`;
          case "size": return `COUNT(*) OVER (${part})`;
        }
      };
      const sorted = n.adds.some((a) => WHATS[a.what].sorted);
      return `SELECT *${n.adds.map((a, i) => `,\n       ${sql(a)} AS ${q(names[i])}`).join("")}\nFROM ${from}${sorted ? `\nWINDOW w AS (${[part, `ORDER BY ${order}`].filter(Boolean).join(" ")})` : ""}${by || order ? `\nORDER BY ${[by, order].filter(Boolean).join(", ")}` : ""}`;
    },
    summary: (n, t) => `${n.by.length ? `${n.by.join("・")} ごと → ` : ""}${addedNames(n, t.cols()).join("・") || "追加する列なし"}`,
    read: (v) => ({
      kind: "window", by: texts(v.by), order: str(v.order), desc: v.desc === true,
      adds: objs(v.adds).map((a) => ({ what: oneOf(a.what, Object.keys(WHATS) as What[], "number"), column: str(a.column), n: str(a.n), name: str(a.name) })),
    }),
  },

  band: {
    make: () => ({ kind: "band", name: "", bands: [{ column: "", op: "ge", value: "", to: "" }], other: "" }),
    columns: (n, t) => [...t.cols(), col(n.name.trim() || fresh(t.cols(), "区分"))],
    body(n, t) {
      const from = t.from();
      const cols = t.cols();
      const list = n.bands.filter((b) => !waiting(b));
      if (!list.length) t.fail("区分の条件を入力");
      if (n.name.trim()) t.once([...cols.map((c) => c.name), n.name.trim()]);
      const when = list.map((b) => { t.known(cols, b.column); return `WHEN ${ruleSql(b, cols)} THEN ${b.to.trim() ? sqlQuote(b.to.trim()) : t.fail("区分の名前を入力")}`; });
      return `SELECT *,\n       CASE ${when.join("\n            ")}${n.other.trim() ? `\n            ELSE ${sqlQuote(n.other.trim())}` : ""} END AS ${q(n.name.trim() || fresh(cols, "区分"))}\nFROM ${from}`;
    },
    summary: (n) => [...n.bands.filter((b) => !waiting(b)).map((b) => b.to.trim()), n.other.trim()].filter(Boolean).join("・") || "区分なし",
    read: (v) => ({ kind: "band", name: str(v.name), bands: objs(v.bands).map((b) => ({ ...ruleOf(b), to: str(b.to) })), other: str(v.other) }),
  },

  pivot: {
    make: () => ({ kind: "pivot", rows: [], column: "", bin: "", values: [], figure: COUNT, total: true }),
    columns: (n, t) => [...groupedCols(n.rows, t.cols()), ...pivotNames(n).map(num)],
    body(n, t) {
      const from = t.from();
      const cols = t.cols();
      if (!n.rows.length) t.fail("縦の列を選択");
      if (!n.column) t.fail("横の列を選択");
      if (!n.values.length) t.fail("「値を読み込む」で、横に並べる値を指定");
      const names = pivotNames(n);
      const x = binned(t.known(cols, n.column), n.bin);
      const own = find(cols, n.column);
      const text = Boolean(n.bin) || own?.type === "TEXT";
      // 計算した列は、数か文字か分からない（5 と '5' は別の値）
      const is = (v: string) => (v !== "" ? (!text && v.trim() && Number.isFinite(Number(v)) ? `${x} IN (${Number(v)}, ${sqlQuote(v)})` : `${x} = ${sqlQuote(v)}`) : text && !own?.date ? `${x} IS NULL OR ${x} = ''` : `${x} IS NULL`);
      const figure = figureSql(n.figure, cols, t);
      const picked = [
        ...n.rows.map((g) => { const c = t.known(cols, g.column); return g.bin ? `${binSql(c, g.bin)} AS ${q(groupName(g))}` : c; }),
        ...n.values.map((v, i) => `${figure} FILTER (WHERE ${is(v)}) AS ${q(names[i])}`),
        ...(n.total ? [`${figure} AS ${q(names.at(-1)!)}`] : []),
      ];
      const at = n.rows.map((_g, i) => i + 1).join(", ");
      const order = n.rows.map((g, i) => (g.bin && binOrder(t.known(cols, g.column), g.bin)) || String(i + 1)).join(", ");
      return `SELECT ${picked.join(",\n       ")}\nFROM ${from}\nGROUP BY ${at}\nORDER BY ${order}`;
    },
    summary: (n) => `${n.rows.map(groupName).join("・") || "縦の列なし"} × ${n.column ? groupName(n) : "横の列なし"}`,
    read: (v) => ({ kind: "pivot", rows: groupedOf(v.rows), column: str(v.column), bin: binOf(v.bin), values: texts(v.values), figure: figureOf(isObject(v.figure)), total: v.total !== false }),
  },

  fill: {
    make: () => ({ kind: "fill", column: "", bin: "day", from: "", to: "", by: "", figures: [COUNT] }),
    guess: (n, t) => (n.column ? {} : { column: mainTime(t.cols()) }),
    columns(n, t) {
      const cols = t.cols();
      const heads = [col(groupName(n)), ...(n.by && find(cols, n.by) ? [{ ...find(cols, n.by)!, oid: false }] : [])];
      return [...heads, ...figureCols(n.figures, figureNames(n.figures, heads.map((c) => c.name)), cols)];
    },
    body(n, t) {
      const from = t.from();
      const cols = t.cols();
      const c = n.column ? t.known(cols, n.column) : t.fail("日時の列を選択");
      if (!n.figures.length) t.fail("集計を追加");
      const [first, last] = [dayOf(n.from, t), dayOf(n.to, t)];
      if (first && last && first > last) t.fail("期間の開始が終了より後");
      const by = n.by ? t.known(cols, n.by) : "";
      const heads = [groupName(n), ...(n.by ? [n.by] : [])];
      const names = figureNames(n.figures, heads);
      const [sums, days] = [t.spare("数えた行"), t.spare("暦")];
      const where = [first ? `${c} >= ${sqlQuote(startOf(first, n.bin))}` : "", last ? `${c} < ${sqlQuote(nextDay(last))}` : "", first ? "" : `${c} IS NOT NULL`].filter(Boolean);
      const next = n.bin === "month" ? `SUBSTR(DATE(日 || '-01', '${STEP.month}'), 1, 7)` : `DATE(日, '${STEP[n.bin]}')`;
      const edge = (v: string, f: "MIN" | "MAX") => (v ? sqlQuote(startOf(v, n.bin)) : `(SELECT ${f}(日) FROM ${sums})`);
      return `WITH RECURSIVE ${sums} AS (
  SELECT ${binSql(c, n.bin)} AS 日${by ? `, ${by} AS 組` : ""}, ${n.figures.map((f, i) => `${figureSql(f, cols, t)} AS 値${i + 1}`).join(", ")}
  FROM ${from}
  WHERE ${where.join(" AND ")}
  GROUP BY 1${by ? ", 2" : ""}
), ${days}(日) AS (
  SELECT ${edge(first, "MIN")}
  UNION ALL
  SELECT ${next} FROM ${days} WHERE 日 < ${edge(last, "MAX")}
)
SELECT d.日 AS ${q(heads[0])}${by ? `, g.組 AS ${q(n.by)}` : ""}, ${n.figures.map((f, i) => `${zero(f) ? `COALESCE(s.値${i + 1}, 0)` : `s.値${i + 1}`} AS ${q(names[i])}`).join(", ")}
FROM ${days} AS d${by ? `\nCROSS JOIN (SELECT DISTINCT 組 FROM ${sums}) AS g` : ""}
LEFT JOIN ${sums} AS s ON s.日 = d.日${by ? " AND s.組 IS g.組" : ""}
WHERE d.日 IS NOT NULL
ORDER BY 1${by ? ", 2" : ""}`;
    },
    summary: (n) => `${n.column || "日時の列なし"}（${binLabel(n.bin)}）${n.by ? `・${n.by} ごと` : ""}`,
    read: (v) => ({ kind: "fill", column: str(v.column), bin: oneOf(v.bin, FILL_BINS, "day"), from: str(v.from), to: str(v.to), by: str(v.by), figures: objs(v.figures).map(figureOf) }),
  },

  sky: {
    make: () => ({ kind: "sky", column: "", sun: true, day: true, cloud: false }),
    guess: (n, t) => (n.column ? {} : { column: mainTime(t.cols()) }),
    columns: (n, t) => plus(t.cols(), ...skyNames(n)).map((c) => (/^昼夜\d*$/.test(c.name) ? { ...c, type: "TEXT" as const } : c)),
    body(n, t) {
      const from = t.from();
      if (!skyNames(n).length) return `SELECT *\nFROM ${from}`;
      const cols = t.cols();
      t.placed("in");
      const at = n.column ? t.known(cols, n.column) : t.fail("日時の列を選択");
      const sun = `SUN_ELEVATION(${SHAPE}, ${at})`;
      const names = plus(cols, ...skyNames(n)).slice(cols.length).map((c) => q(c.name));
      const sql = [
        ...(n.sun ? [`ROUND(${sun}, 1)`] : []),
        // 位置や日時のない行は、昼でも夜でもなく空
        ...(n.day ? [`CASE WHEN ${sun} >= 0 THEN '昼' WHEN ${sun} >= -6 THEN '薄明' WHEN ${sun} < -6 THEN '夜' END`] : []),
        ...(n.cloud ? [`CLOUD_COVER(${SHAPE}, ${at})`] : []),
      ];
      return `SELECT *${sql.map((x, i) => `,\n       ${x} AS ${names[i]}`).join("")}\nFROM ${from}`;
    },
    summary: (n) => skyNames(n).join("・") || "付ける列なし",
    read: (v) => ({ kind: "sky", column: str(v.column), sun: v.sun !== false, day: v.day !== false, cloud: v.cloud === true }),
  },

  code: {
    make: () => ({ kind: "code", sql: "SELECT *\nFROM 入力1" }),
    columns: (n, t) => { const got = codeColumns(n, t); return Array.isArray(got) ? got : []; },
    body(n, t) {
      const sql = codeSql(n.sql, t);
      const got = probed(sql, t.inputs());
      return typeof got === "string" ? t.fail(got) : sql;
    },
    summary: (n) => n.sql.replace(/\s+/g, " ").trim() || "SQL なし",
    read: (v) => ({ kind: "code", sql: str(v.sql) }),
  },
};

const skyNames = (n: NodeOf<"sky">) => [...(n.sun ? ["太陽高度"] : []), ...(n.day ? ["昼夜"] : []), ...(n.cloud ? ["雲量"] : [])];
const isObject = (v: unknown): Record<string, unknown> => objs([v])[0] ?? {};
/** 横に並ぶ列の名前（値そのもの。空は「（空）」）と「計」。 */
function pivotNames(n: NodeOf<"pivot">): string[] {
  const taken = n.rows.map((g) => col(groupName(g)));
  return [...n.values.map((v) => v || "（空）"), ...(n.total ? ["計"] : [])].map((x) => { const name = fresh(taken, x); taken.push(col(name)); return name; });
}

/** 横に並べる値を聞く SQL（from: その部品の入力。多い順でなく、値・曜日などの順）。 */
export function valuesSql(n: NodeOf<"pivot">, t: Tools, from: string, most: number): string {
  const c = n.column ? t.known(t.cols(), n.column) : t.fail("横の列を選択");
  return `SELECT ${binned(c, n.bin)} AS 値\nFROM ${from}\nGROUP BY 1\nORDER BY ${binOrder(c, n.bin) ?? "1"}\nLIMIT ${most}`;
}

export const isPart = (kind: string): kind is PartKind => Object.hasOwn(PARTS, kind);
