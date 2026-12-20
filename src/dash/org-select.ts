// 条件「組織」（ダッシュボードの部品 A18、2026-12-20）: 組織台帳の木（組織 ▸ 下の組織）で選び、選んだ組織とその下の組織で
// データを絞る。絞り方は 2 つ: 組織の列（ORG_ID など。組織の紐付け・組織台帳・組織の列のあるビュー）の値で、または
// 組織の持つもの（観測記録ドックの「組織」と同じ: 紐付けた分類とその下・個体・対象物・記録。MIKAGE の core/obs/org_scope.py）で。
// DOM なし（単体テストが読む）。
import { quoteName, sqlQuote } from "../sql/text";
import { dayText } from "../core/zone";
import {
  type OrgBook, type OrgColumns, type TaxonomyMaster, type TreeNode, type ValueCount, EMPTY_KEY, ORG_HEAD, atOrBelow, orgBelow, orgFind, orgScope, orgWhere,
  pathOf, wordsOf,
} from "./trees";
import { tally } from "./places";

/** 組織の条件の絞り方: 組織の列の値・組織の持つもの。 */
export type OrgBy = "org" | "holding";
export const ORG_BY: [OrgBy, string][] = [["org", "組織の列（組織 ID）"], ["holding", "組織の持つもの（分類・個体・対象物・記録）"]];
/** 組織台帳にない組織 ID の値（の頭）。 */
export const OTHER_ORGS = "他:";

const lower = (s: string) => (s ?? "").trim().toLowerCase();
const node = (key: string, label: string, level: string, extra: Partial<TreeNode> = {}): TreeNode => ({ key, label, level, children: [], count: 0, all: 0, words: wordsOf(label), ...extra });

function prune(nodes: TreeNode[], keep: Set<string>): TreeNode[] {
  return nodes.flatMap((n) => {
    const children = prune(n.children, keep);
    return n.all > 0 || children.length || keep.has(n.key) ? [{ ...n, children }] : [];
  });
}

/** 組織の木（組織 ▸ 下の組織。表示順、なければよみがな順）の点。輪になる上位の組織は、いちばん上に出す。 */
function orgNodes(book: OrgBook): TreeNode[] {
  const nodes = new Map(book.orgs.map((o) => [lower(o.id), node(ORG_HEAD + o.id, o.name, "組織", {
    words: wordsOf(o.name, o.kana, ...o.aliases, o.id), ...(!o.active ? { badge: "使用停止", tone: "warn" as const } : {}),
  })]));
  const sort = (a: (typeof book.orgs)[number], b: (typeof book.orgs)[number]) =>
    (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || (a.kana || a.name).localeCompare(b.kana || b.name, "ja");
  const roots: TreeNode[] = [];
  const parentOf = (id: string): string => {
    const o = orgFind(book, id);
    if (!o?.parent || !nodes.has(lower(o.parent))) return "";
    // 輪: 上をたどって自分に戻るなら上位なしにする
    for (let seen = new Set([lower(id)]), p = o.parent; p; p = orgFind(book, p)?.parent ?? "") {
      if (seen.has(lower(p))) return "";
      seen.add(lower(p));
    }
    return lower(o.parent);
  };
  for (const o of [...book.orgs].sort(sort)) {
    const n = nodes.get(lower(o.id))!;
    const up = parentOf(o.id);
    if (up) nodes.get(up)!.children.push(n);
    else roots.push(n);
  }
  return roots;
}

/**
 * 組織の木と件数。by が org ならデータの値（組織 ID）で数え、その組織と上の組織に足す。holding なら（分類・個体ごとの件数から）
 * 組織の持つもの（その組織と下の組織に紐付いたもの）に当たる件数。holding は件数のない組織も出す（持つものは期間で変わる）。
 */
export function orgTreeOf(book: OrgBook | null, tax: TaxonomyMaster | null, counts: ValueCount[], opts: { by?: OrgBy; all?: boolean; keep?: string[] } = {}): TreeNode[] {
  const by = opts.by ?? "org";
  const keep = new Set(opts.keep ?? []);
  const roots = book ? orgNodes(book) : [];
  if (by === "holding") {
    if (book) {
      // 組織ごとに、直接の持つもの（下の組織の分は tally が上へ足す）
      const own = new Map(book.orgs.map((o) => [o.id, orgScope({ orgs: [o], links: book.links }, o.id, tax)]));
      tally(roots, counts, (v) => {
        const path = pathOf(v.value ?? "");
        const hits: string[] = [];
        for (const [id, s] of own) {
          if (!s) continue;
          const mine = v.member ? s.members.has(v.member) : false;
          const linked = !mine && path.length > 0 && !(v.member && s.elsewhere.has(v.member)) && s.linked.some((l) => atOrBelow(path, l.path));
          if (mine || linked) hits.push(ORG_HEAD + id);
        }
        return hits;
      });
    }
    return roots;
  }
  const others = node(OTHER_ORGS, "（組織台帳にない）", "");
  const empty = node(EMPTY_KEY, "（空）", "");
  const ids = new Map((book?.orgs ?? []).map((o) => [lower(o.id), o.id]));
  const hits = new Map<ValueCount, string[]>();
  for (const v of counts) {
    if (v.value === null || v.value === "") continue;
    const id = ids.get(lower(v.value));
    if (id) { hits.set(v, [ORG_HEAD + id]); continue; }
    const key = OTHER_ORGS + v.value;
    if (!others.children.some((c) => c.key === key)) others.children.push(node(key, v.value, ""));
    hits.set(v, [key]);
  }
  others.children.sort((a, b) => a.label.localeCompare(b.label, "ja"));
  if (others.children.length) roots.push(others);
  if (counts.some((v) => v.value === null || v.value === "") || keep.has(EMPTY_KEY)) roots.push(empty);
  tally(roots, counts, (v) => (v.value === null || v.value === "" ? [EMPTY_KEY] : hits.get(v) ?? []));
  return opts.all ? roots : prune(roots, keep);
}

/**
 * 選んだ組織（とその下の組織）でデータを絞る SQL の条件。by が org なら列の値（大文字・小文字を問わず）、holding なら組織の持つもの
 * （cols の分類・個体・対象物・記録の列と日時の列。紐付けの期間の中の記録だけ）。台帳を読む前は ""、当たるものがなければ "0"。
 */
export function orgSelectWhere(column: string, by: OrgBy, keys: string[], book: OrgBook | null, tax: TaxonomyMaster | null, cols: Omit<OrgColumns, "kind"> = { member: "", thing: "", record: "", time: "" }): string {
  if (!keys.length || (by === "org" && !column)) return "";
  const c = quoteName(column);
  const parts: string[] = [];
  const want = new Set<string>();
  for (const k of keys) {
    if (k === EMPTY_KEY) {
      if (by === "org") parts.push(`(${c} IS NULL OR TRIM(${c}) = '')`);
    } else if (k.startsWith(OTHER_ORGS)) {
      if (by === "org") want.add(lower(k.slice(OTHER_ORGS.length)));
    } else if (k.startsWith(ORG_HEAD)) {
      if (!book) return "";
      const id = k.slice(ORG_HEAD.length);
      if (by === "org") for (const x of orgBelow(book, id)) want.add(x);
      else {
        const scope = orgScope(book, id, tax);
        if (scope) parts.push(orgWhere(scope, { kind: column, ...cols }, dayText, tax));
      }
    }
  }
  want.delete("");
  if (want.size) {
    const list = [...want].sort();
    parts.push(list.length === 1 ? `LOWER(TRIM(${c})) = ${sqlQuote(list[0])}` : `LOWER(TRIM(${c})) IN (${list.map(sqlQuote).join(", ")})`);
  }
  const real = parts.filter((x) => x !== "0");
  if (!real.length) return "0";
  return real.length > 1 ? `(${real.join(" OR ")})` : real[0];
}

/** 上の欄の言葉（組織の名前。下の組織も含むので「以下」）。 */
export function orgText(key: string, book: OrgBook | null): string {
  if (key === EMPTY_KEY) return "（空）";
  if (key.startsWith(OTHER_ORGS)) return key.slice(OTHER_ORGS.length);
  const id = key.startsWith(ORG_HEAD) ? key.slice(ORG_HEAD.length) : key;
  const o = book ? orgFind(book, id) : undefined;
  const below = o && book ? orgBelow(book, o.id).size - 1 : 0;
  return `${o?.name ?? id}${below ? " 以下" : ""}`;
}
