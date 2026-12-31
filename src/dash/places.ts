// MIKAGE の条件のパネルの残り: 地域（共有の関心地域・地名）・チーム・人・イベント。木と、データを絞る SQL の条件と、
// 上の欄の言葉。DOM なし（単体テストが読む）。1 つの値が木のいくつもの枝に当たる（地域は重なる・人は 2 つのチームに入る）
// ので、件数は「値ごとに当たる点とその上を 1 回ずつ」数える（tally）。
import { quoteName, sqlQuote } from "../sql/text";
import { namedHits } from "../sql/geo";
import { type TreeNode, type ValueCount, EMPTY_KEY, wordsOf } from "./trees";

const lower = (s: string) => (s ?? "").trim().toLowerCase();
const byText = (a: string, b: string) => a.localeCompare(b, "ja");
const inList = (c: string, values: string[]) => (values.length === 1 ? `${c} = ${sqlQuote(values[0])}` : `${c} IN (${values.map(sqlQuote).join(", ")})`);
const orAll = (parts: string[]) => (parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0] ?? "");
const node = (key: string, label: string, level: string, extra: Partial<TreeNode> = {}): TreeNode => ({ key, label, level, children: [], count: 0, all: 0, words: wordsOf(label), ...extra });

/** 件数 0 の枝を落とす（keep の鍵は残す）。 */
function prune(nodes: TreeNode[], keep: Set<string>): TreeNode[] {
  return nodes.flatMap((n) => {
    const children = prune(n.children, keep);
    return n.all > 0 || children.length || keep.has(n.key) ? [{ ...n, children }] : [];
  });
}

/**
 * 値ごとの件数を木に数える。hitsOf: 値 → 当たる点の鍵（同じ鍵が木の何か所にあってもすべて）。当たった点とその上の点に、
 * 値 1 つにつき 1 回ずつ足す（親の地域と子の地域の両方に当たっても、親には 1 回）。
 */
export function tally(roots: TreeNode[], counts: ValueCount[], hitsOf: (v: ValueCount) => string[]): void {
  const at = new Map<string, TreeNode[]>();
  const up = new Map<TreeNode, TreeNode | null>();
  const walk = (list: TreeNode[], parent: TreeNode | null) => {
    for (const n of list) {
      at.set(n.key, [...(at.get(n.key) ?? []), n]);
      up.set(n, parent);
      walk(n.children, n);
    }
  };
  walk(roots, null);
  for (const v of counts) {
    const seen = new Set<TreeNode>();
    for (const k of hitsOf(v)) for (const n of at.get(k) ?? []) {
      for (let x: TreeNode | null = n; x && !seen.has(x); x = up.get(x) ?? null) seen.add(x);
    }
    for (const n of seen) {
      n.count += v.count;
      n.all += v.all;
    }
  }
}

/** 選んだ鍵から、頭（「リスト:」など）の付いた鍵を分ける。 */
export function splitHead(keys: string[], head: string): { head: string; keys: string[] } {
  const h = keys.find((k) => k.startsWith(head));
  return { head: h ? h.slice(head.length) : "", keys: keys.filter((k) => !k.startsWith(head)) };
}

// ---- 地域（共有の関心地域・地名）-----------------------------------------------------------------------------

export interface Area {
  oid: number | null;
  /** 管理番号（NAMED_AREA_ID。ない行もある）。 */
  id: string;
  name: string;
  kana: string;
  aliases: string[];
  kind: string;
  country: string;
  category: string;
  /** 上位の地域の管理番号。 */
  parent: string;
  use: string;
  active: boolean;
  /** 形（WKT。読まなかった・ないときは ""）。 */
  shape: string;
}
export interface AreaCategory { id: string; name: string; parent: string; order: number | null; active: boolean }
export interface Country { code: string; name: string }
export interface AreaList { id: string; name: string; share: string; team: string; owner: string; items: string[] }
export interface AreaBook { areas: Area[]; categories: AreaCategory[]; countries: Country[]; lists: AreaList[] }

/** 地域の列の中身: 管理番号・地名の OBJECTID・地名・形状（位置で重なる）。 */
export type AreaBy = "id" | "oid" | "name" | "shape" | "aoi";
export const AREA_BY: [AreaBy, string][] = [["id", "管理番号"], ["oid", "地名の OBJECTID"], ["name", "地名"], ["shape", "形状（位置で重なる）"], ["aoi", "位置（位置のあるすべてのデータを絞り込み）"]];
/** 地域の木の分け方（MIKAGE の「共有」の一覧と同じ）。 */
export type AreaGroup = "parent" | "category";
export const AREA_GROUPS: [AreaGroup, string][] = [["parent", "上位の地域別（国 ▸ 上位の地域 ▸ 地域）"], ["category", "カテゴリー別"]];

export const AREA_HEAD = "地域:";
export const COUNTRY_HEAD = "国:";
export const CATEGORY_HEAD = "カテゴリー:";
export const LIST_HEAD = "リスト:";
/** どの地域にも当たらない値（の頭。形のときは値なしで 1 つ）。 */
export const OTHER_AREAS = "他:";

/** 地域の鍵（管理番号、なければ #OBJECTID）。 */
export const areaKey = (a: Area) => (a.id ? a.id.toUpperCase() : `#${a.oid ?? ""}`);

/** 見える管理番号リスト（MIKAGE と同じ読み分け: 全員・自分のチーム・自分のもの）。users はサインインした名前。 */
export function visibleLists(lists: AreaList[], users: string[], teams: { name: string; members: string[] }[] = []): AreaList[] {
  const me = new Set(users.map(lower).filter(Boolean));
  const mine = (u: string) => me.has(lower(u));
  return lists.filter((l) => {
    const share = l.share.trim();
    if (!share || share === "全員") return true;
    if (mine(l.owner)) return true;
    if (share === "チーム") return teams.some((t) => lower(t.name) === lower(l.team) && t.members.some(mine));
    return false;
  });
}

/** 地域の下の地域（自分も。上位の管理番号でたどる、輪は止める）。 */
function areasBelow(book: AreaBook, roots: Area[], scope: Set<string> | null): Area[] {
  const kids = new Map<string, Area[]>();
  for (const a of book.areas) if (a.parent) kids.set(lower(a.parent), [...(kids.get(lower(a.parent)) ?? []), a]);
  const out = new Set<Area>();
  const walk = (a: Area) => {
    if (out.has(a) || (scope && !scope.has(areaKey(a)))) return;
    out.add(a);
    if (a.id) for (const c of kids.get(lower(a.id)) ?? []) walk(c);
  };
  roots.forEach(walk);
  return [...out];
}

/** カテゴリーとその下のカテゴリーの ID（小文字）。 */
function categoriesBelow(book: AreaBook, id: string): Set<string> {
  const out = new Set<string>([lower(id)]);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of book.categories) if (c.parent && out.has(lower(c.parent)) && !out.has(lower(c.id))) { out.add(lower(c.id)); grew = true; }
  }
  return out;
}

/** リストの地域（リストの管理番号の地域。なければ null）。 */
export function listAreas(book: AreaBook, listId: string): Set<string> | null {
  const l = book.lists.find((x) => x.id === listId);
  if (!l) return null;
  const ids = new Set(l.items.map((x) => x.toUpperCase()));
  return new Set(book.areas.filter((a) => a.id && ids.has(a.id.toUpperCase())).map(areaKey));
}

/** 選んだ鍵 → 地域（国・カテゴリーはその地域とその下、地域はその下も。scope は木に出した地域）。 */
export function areasOfKeys(book: AreaBook, keys: string[], scope: Set<string> | null = null): Area[] {
  const out = new Set<Area>();
  const inScope = (a: Area) => !scope || scope.has(areaKey(a));
  for (const k of keys) {
    let roots: Area[] = [];
    if (k.startsWith(AREA_HEAD)) roots = book.areas.filter((a) => areaKey(a) === k.slice(AREA_HEAD.length));
    else if (k.startsWith(COUNTRY_HEAD)) roots = book.areas.filter((a) => lower(a.country) === lower(k.slice(COUNTRY_HEAD.length)) && inScope(a));
    else if (k.startsWith(CATEGORY_HEAD)) {
      const id = k.slice(CATEGORY_HEAD.length);
      const cats = id ? categoriesBelow(book, id) : null;
      roots = book.areas.filter((a) => (cats ? cats.has(lower(a.category)) : !a.category) && inScope(a));
    }
    for (const a of areasBelow(book, roots, scope)) out.add(a);
  }
  return [...out];
}

/** 値 → 当たる地域の鍵（by の比べ方。形はページに入れた地域の形と重なるもの）。 */
export function areaMatcher(book: AreaBook | null, by: AreaBy): (value: string | null) => string[] {
  const areas = book?.areas ?? [];
  if (by === "shape") return (v) => (v ? namedHits("area", v) : []);
  const index = new Map<string, string[]>();
  for (const a of areas) {
    const k = by === "id" ? (a.id ? a.id.toUpperCase() : "") : by === "oid" ? (a.oid !== null ? String(a.oid) : "") : a.name.trim();
    if (k) index.set(k, [...(index.get(k) ?? []), areaKey(a)]);
  }
  return (v) => {
    if (v === null || v === "") return [];
    const t = String(v).trim();
    return index.get(by === "id" ? t.toUpperCase() : by === "oid" ? String(Number(t)) : t) ?? [];
  };
}

interface AreaTreeOptions { by?: AreaBy; group?: AreaGroup; all?: boolean; keep?: string[]; list?: string }

const isBlank = (v: string | null): v is "" | null => v === null || v === "";

/** 地域の情報がないとき: 値の一覧。 */
function valueList(counts: ValueCount[], by: AreaBy, empty: TreeNode, keepEmpty: boolean): TreeNode[] {
  const out = new Map<string, TreeNode>();
  for (const v of counts) {
    const n = isBlank(v.value) ? empty : out.get(v.value) ?? node(OTHER_AREAS + v.value, v.value, "");
    if (n !== empty) out.set(v.value!, n);
    n.count += v.count;
    n.all += v.all;
  }
  const list = by === "shape" ? [] : [...out.values()].sort((a, b) => byText(a.label, b.label));
  return empty.all || keepEmpty ? [...list, empty] : list;
}

const STOPPED = { badge: "停止中", tone: "warn" as const };

/** 地域の点（吹き出しに管理番号・種類・カテゴリー・用途・別名）。 */
function areaNode(a: Area, category: AreaBook["categories"][number] | undefined): TreeNode {
  const hint = [a.id ? `管理番号 ${a.id}` : "", a.kind ? `種類 ${a.kind}` : "", category ? `カテゴリー ${category.name}` : "", a.use ? `用途 ${a.use}` : "",
    a.aliases.length ? `別名 ${a.aliases.join("、")}` : ""].filter(Boolean).join("\n");
  return node(AREA_HEAD + areaKey(a), a.name || a.id, a.kind || "地域", { words: wordsOf(a.name, a.kana, ...a.aliases, a.id), ...(hint ? { hint } : {}), ...(!a.active ? STOPPED : {}) });
}

/** 地域の点を上位の地域の下へ置き、上位のない地域を返す（輪は止める）。 */
function nestAreas(areas: Area[], nodes: Map<string, TreeNode>): Area[] {
  const byId = new Map(areas.filter((a) => a.id).map((a) => [lower(a.id), a]));
  const parentOf = (a: Area) => (a.parent ? byId.get(lower(a.parent)) : undefined);
  const inCircle = (a: Area) => {
    const seen = new Set<Area>([a]);
    for (let q = parentOf(a); q; q = parentOf(q)) {
      if (seen.has(q)) return true;
      seen.add(q);
    }
    return false;
  };
  const tops: Area[] = [];
  for (const a of areas) {
    const p = inCircle(a) ? undefined : parentOf(a);
    if (p) nodes.get(areaKey(p))!.children.push(nodes.get(areaKey(a))!);
    else tops.push(a);
  }
  return tops;
}

type SortAreas = (list: TreeNode[]) => void;
/** 地域の点を読みの順に（下の地域も）。 */
function areaSorter(areas: Area[]): SortAreas {
  const sortName = (a: Area) => a.kana || a.name;
  const order = new Map([...areas].sort((x, y) => byText(sortName(x), sortName(y))).map((a, i) => [areaKey(a), i]));
  const at = (n: TreeNode) => order.get(n.key.slice(AREA_HEAD.length)) ?? 0;
  const sort: SortAreas = (list) => {
    list.sort((x, y) => at(x) - at(y));
    for (const n of list) sort(n.children);
  };
  return sort;
}

/** カテゴリーの木（上のカテゴリーも出す。並びは表示順・名前）。 */
function categoryRoots(book: AreaBook, tops: Area[], nodeOf: (a: Area) => TreeNode, sortAreas: SortAreas): TreeNode[] {
  const cats = new Map(book.categories.map((c) => [lower(c.id), c]));
  const roots: TreeNode[] = [];
  const catNodes = new Map<string, TreeNode>();
  const catNode = (id: string): TreeNode => {
    const k = lower(id);
    let n = catNodes.get(k);
    if (n) return n;
    const c = cats.get(k);
    n = node(CATEGORY_HEAD + (c?.id ?? id), id ? c?.name || id : "（カテゴリーなし）", id ? "カテゴリー" : "", { ...(c && !c.active ? STOPPED : {}) });
    catNodes.set(k, n);
    return n;
  };
  for (const c of book.categories) catNode(c.id);
  for (const a of tops) catNode(a.category).children.push(nodeOf(a));
  const placed = new Set<string>();
  const place = (k: string) => {
    if (placed.has(k)) return;
    placed.add(k);
    const c = cats.get(k);
    const parent = c?.parent ? lower(c.parent) : "";
    if (parent && cats.has(parent) && parent !== k) {
      place(parent);
      catNode(cats.get(parent)!.id).children.unshift(catNode(c!.id));
    } else roots.push(catNode(c?.id ?? ""));
  };
  for (const k of [...catNodes.keys()]) place(k);
  const catOrder = (n: TreeNode) => {
    const c = cats.get(lower(n.key.slice(CATEGORY_HEAD.length)));
    return [c ? 0 : 1, c?.order ?? Number.MAX_SAFE_INTEGER, n.label] as const;
  };
  const sortCats = (list: TreeNode[]) => {
    const cs = list.filter((n) => n.key.startsWith(CATEGORY_HEAD));
    const as = list.filter((n) => !n.key.startsWith(CATEGORY_HEAD));
    cs.sort((x, y) => { const a = catOrder(x), b = catOrder(y); return a[0] - b[0] || a[1] - b[1] || byText(a[2], b[2]); });
    for (const c of cs) sortCats(c.children);
    sortAreas(as);
    list.splice(0, list.length, ...cs, ...as);
  };
  sortCats(roots);
  return roots;
}

/** 国 ▸ 地域。国が 1 つなら国の段を出さない（keep にあれば出す）。 */
function countryRoots(book: AreaBook, tops: Area[], nodeOf: (a: Area) => TreeNode, sortAreas: SortAreas, keep: Set<string>): TreeNode[] {
  const countries = new Map(book.countries.map((c) => [lower(c.code), c]));
  const countryNodes = new Map<string, TreeNode>();
  for (const a of tops) {
    const k = lower(a.country);
    let n = countryNodes.get(k);
    if (!n) {
      const c = countries.get(k);
      n = node(COUNTRY_HEAD + (c?.code ?? a.country), a.country ? c?.name || a.country : "（国なし）", a.country ? "国" : "", { words: wordsOf(c?.name, a.country) });
      countryNodes.set(k, n);
    }
    n.children.push(nodeOf(a));
  }
  const roots = [...countryNodes.values()].sort((x, y) => (x.key === COUNTRY_HEAD ? 1 : y.key === COUNTRY_HEAD ? -1 : byText(x.label, y.label)));
  for (const r of roots) sortAreas(r.children);
  return roots.length === 1 && !keep.has(roots[0].key) ? roots[0].children : roots;
}

/** 値 → 当たる点の鍵。どの地域にも当たらない値は others の下に（scope: リストの地域だけの木では出さない）。 */
function placeValues(counts: ValueCount[], match: (v: string | null) => string[], known: (key: string) => boolean, others: TreeNode, by: AreaBy, scope: boolean): Map<ValueCount, string[]> {
  const hits = new Map<ValueCount, string[]>();
  for (const v of counts) {
    if (isBlank(v.value)) continue;
    const h = match(v.value).filter(known);
    if (h.length) hits.set(v, h.map((k) => AREA_HEAD + k));
    else if (scope) continue;
    else if (by === "shape") hits.set(v, [OTHER_AREAS]);
    else {
      const key = OTHER_AREAS + v.value;
      if (!others.children.some((c) => c.key === key)) others.children.push(node(key, v.value, ""));
      hits.set(v, [key]);
    }
  }
  others.children.sort((a, b) => byText(a.label, b.label));
  return hits;
}

/**
 * 地域の木。上位の地域別: 国 ▸ 地域 ▸ 下の地域、カテゴリー別: カテゴリー ▸ 下のカテゴリー ▸ 地域 ▸ 下の地域（上位の地域が
 * 木にあれば、カテゴリーが違ってもその下に）。list はリストの ID（その地域だけ）。どの地域にも当たらない値は「（地域にない）」。
 */
export function areaTree(book: AreaBook | null, counts: ValueCount[], opts: AreaTreeOptions = {}): TreeNode[] {
  const by = opts.by ?? "id";
  const shape = by === "shape";
  const keep = new Set(opts.keep ?? []);
  const empty = node(EMPTY_KEY, shape ? "（形なし）" : "（空）", "");
  if (!book || !book.areas.length) return valueList(counts, by, empty, keep.has(EMPTY_KEY));
  const scope = opts.list ? listAreas(book, opts.list) : null;
  const areas = book.areas.filter((a) => !scope || scope.has(areaKey(a)));
  const cats = new Map(book.categories.map((c) => [lower(c.id), c]));
  const nodes = new Map(areas.map((a) => [areaKey(a), areaNode(a, cats.get(lower(a.category)))]));
  const nodeOf = (a: Area) => nodes.get(areaKey(a))!;
  const tops = nestAreas(areas, nodes);
  const sortAreas = areaSorter(areas);
  const roots = opts.group === "category" ? categoryRoots(book, tops, nodeOf, sortAreas) : countryRoots(book, tops, nodeOf, sortAreas, keep);
  const others = node(OTHER_AREAS, shape ? "（どの地域にもない）" : "（地域にない）", "");
  const hits = placeValues(counts, areaMatcher(book, by), (k) => nodes.has(k), others, by, scope !== null);
  const nowhere = shape && [...hits.values()].some(([k]) => k === OTHER_AREAS);
  if (others.children.length || nowhere || keep.has(OTHER_AREAS)) roots.push(others);
  if (!scope && (counts.some((v) => isBlank(v.value)) || keep.has(EMPTY_KEY))) roots.push(empty);
  tally(roots, counts, (v) => (isBlank(v.value) ? (scope ? [] : [EMPTY_KEY]) : hits.get(v) ?? []));
  return opts.all ? roots : prune(roots, keep);
}

/** 地域で絞る条件（"" は絞らない、"0" は何も当たらない）。scope はリストの地域（null はすべて）。 */
export function areaWhere(column: string, by: AreaBy, keys: string[], book: AreaBook | null, scope: Set<string> | null = null): string {
  if (!column || !keys.length) return "";
  const c = quoteName(column);
  const parts: string[] = [];
  const raw: string[] = [];
  const picked = book ? areasOfKeys(book, keys.filter((k) => !k.startsWith(OTHER_AREAS) && k !== EMPTY_KEY), scope) : [];
  for (const k of keys) {
    if (k === EMPTY_KEY) parts.push(`(${c} IS NULL OR ${c} = '')`);
    else if (k === OTHER_AREAS && by === "shape") parts.push(`(${c} IS NOT NULL AND ${c} <> '' AND NOT COALESCE(MIKAGE_IN_SHAPES(${c}, 'area:*'), 0))`);
    else if (k.startsWith(OTHER_AREAS) && k !== OTHER_AREAS) raw.push(k.slice(OTHER_AREAS.length));
    else if (k === OTHER_AREAS) {
      const known = (book?.areas ?? []).map((a) => (by === "id" ? a.id.toUpperCase() : by === "oid" ? (a.oid !== null ? String(a.oid) : "") : a.name)).filter(Boolean);
      parts.push(`(${c} IS NOT NULL AND ${c} <> ''${known.length ? ` AND ${by === "id" ? `UPPER(${c})` : c} NOT IN (${[...new Set(known)].map((x) => (by === "oid" ? x : sqlQuote(x))).join(", ")})` : ""})`);
    }
  }
  if (picked.length) parts.push(areaCondition(c, by, picked));
  if (raw.length) parts.push(inList(c, raw));
  if (!parts.length) return "0";
  return orAll(parts);
}

/** 地域の並び → 列の条件。 */
function areaCondition(c: string, by: AreaBy, areas: Area[]): string {
  if (by === "shape") return `MIKAGE_IN_SHAPES(${c}, ${sqlQuote(areas.map((a) => `area:${areaKey(a)}`).sort().join("\n"))})`;
  if (by === "oid") {
    const oids = [...new Set(areas.flatMap((a) => (a.oid !== null ? [a.oid] : [])))].sort((x, y) => x - y);
    return oids.length ? (oids.length === 1 ? `${c} = ${oids[0]}` : `${c} IN (${oids.join(", ")})`) : "0";
  }
  if (by === "name") {
    const names = [...new Set(areas.map((a) => a.name).filter(Boolean))].sort();
    return names.length ? inList(c, names) : "0";
  }
  const ids = [...new Set(areas.map((a) => a.id.toUpperCase()).filter(Boolean))].sort();
  return ids.length ? inList(`UPPER(${c})`, ids) : "0";
}

/** リストで絞る条件（リストの地域。リストがなければ "0"）。 */
export function listWhere(column: string, by: AreaBy, listId: string, book: AreaBook | null): string {
  if (!column || !listId || !book) return "";
  const scope = listAreas(book, listId);
  if (!scope || !scope.size) return "0";
  return areaCondition(quoteName(column), by, book.areas.filter((a) => scope.has(areaKey(a))));
}

/** 上の欄の言葉（鍵の名前）。 */
export function areaText(key: string, book: AreaBook | null): string {
  if (key === EMPTY_KEY) return "（空）";
  if (key === OTHER_AREAS) return "（地域にない）";
  if (key.startsWith(AREA_HEAD)) {
    const k = key.slice(AREA_HEAD.length);
    return book?.areas.find((a) => areaKey(a) === k)?.name || k;
  }
  if (key.startsWith(COUNTRY_HEAD)) return book?.countries.find((c) => lower(c.code) === lower(key.slice(COUNTRY_HEAD.length)))?.name || key.slice(COUNTRY_HEAD.length) || "（国なし）";
  if (key.startsWith(CATEGORY_HEAD)) return book?.categories.find((c) => lower(c.id) === lower(key.slice(CATEGORY_HEAD.length)))?.name || key.slice(CATEGORY_HEAD.length) || "（カテゴリーなし）";
  if (key.startsWith(OTHER_AREAS)) return key.slice(OTHER_AREAS.length);
  return key;
}

// ---- チーム・人 ----------------------------------------------------------------------------------------------

export interface Team { name: string; members: string[]; order: number | null; active: boolean; note: string; parent: string; portal: string }
export interface UserRow { user: string; team: string; recorder: string }
export interface TeamBook { teams: Team[]; users: UserRow[] }

/** チーム・人の列の中身。 */
export type TeamBy = "team" | "person";
export const TEAM_BY: [TeamBy, string][] = [["team", "チーム名"], ["person", "人（ユーザー名・記録者名）"]];
export const TEAM_HEAD = "チーム:";
export const PERSON_HEAD = "人:";
/** チームの表にないチーム・どのチームにもいない人の値（の頭）。 */
export const OTHER_TEAMS = "他:";
/**
 * 「自分」（見ている人。人で絞るときは自分の記録、チームで絞るときは自分のチーム）。値は保存しても、見る人ごとに変わる
 * （テンプレート「自分の記録」の上の欄など）。見ている人が分からなければ何も当たらない。
 */
export const ME_KEY = "自分:";
let meName = "";
/** 人の名前を比べる形（MIKAGE の same_person と同じ: 小文字、CORP\\name・name@corp は name）。 */
export const personName = (v: string): string => lower(v).split("\\").pop()!.split("@")[0];
/** 見ている人のユーザー名（ダッシュボードの一覧のサインインのユーザー名）。 */
export function setMe(user: string): void {
  meName = personName(user ?? "");
}
export const me = (): string => meName;
/** 自分の値（ユーザー名と記録者名。小文字）。 */
function myNames(book: TeamBook | null): Set<string> {
  const out = new Set<string>();
  if (!meName) return out;
  out.add(meName);
  for (const u of book?.users ?? []) if (personName(u.user) === meName && u.recorder) out.add(lower(u.recorder));
  return out;
}
/** 自分のチーム（メンバーか、利用者の主たるチーム）。 */
function myTeams(book: TeamBook | null): Team[] {
  if (!book || !meName) return [];
  return book.teams.filter((t) => membersOf(book, t).some((m) => personName(m) === meName)
    || book.users.some((u) => personName(u.user) === meName && u.team && lower(u.team) === lower(t.name)));
}

/** チームの上のチームをたどる（輪は止める）。 */
function teamParent(book: TeamBook, t: Team): Team | undefined {
  return t.parent ? book.teams.find((x) => lower(x.name) === lower(t.parent) && x !== t) : undefined;
}

/** チームとその下のチーム。 */
export function teamsBelow(book: TeamBook, name: string): Team[] {
  const out: Team[] = [];
  const walk = (n: string) => {
    for (const t of book.teams) if (lower(t.name) === lower(n) && !out.includes(t)) {
      out.push(t);
      for (const c of book.teams) if (teamParent(book, c) === t) walk(c.name);
    }
  };
  walk(name);
  return out;
}

/** チームの直接のメンバー（メンバーの列と、主たるチームがこのチームの人。小文字で重ねない）。 */
function membersOf(book: TeamBook, t: Team): string[] {
  const out = new Map<string, string>();
  for (const m of t.members) if (m.trim()) out.set(lower(m), m.trim());
  for (const u of book.users) if (u.team && lower(u.team) === lower(t.name) && !out.has(lower(u.user))) out.set(lower(u.user), u.user.trim());
  return [...out.values()];
}

/** 人の値（ユーザー名か記録者名）→ ユーザー名（小文字）。 */
function personIndex(book: TeamBook): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of book.teams) for (const m of membersOf(book, t)) out.set(lower(m), lower(m));
  for (const u of book.users) {
    if (u.user) out.set(lower(u.user), lower(u.user));
    if (u.recorder) out.set(lower(u.recorder), lower(u.user));
  }
  return out;
}

/** チーム ▸ 下のチーム（▸ 人）の木。by が person なら人の値で数え、人は入っているチームのどれにも出る。 */
export function teamTree(book: TeamBook | null, counts: ValueCount[], opts: { by?: TeamBy; all?: boolean; keep?: string[] } = {}): TreeNode[] {
  const by = opts.by ?? "team";
  const keep = new Set(opts.keep ?? []);
  const empty = node(EMPTY_KEY, "（空）", "");
  const others = node(OTHER_TEAMS, by === "team" ? "（チームの表にない）" : "（所属チームなし）", "");
  const roots: TreeNode[] = [];
  const recorder = new Map((book?.users ?? []).filter((u) => u.recorder).map((u) => [lower(u.user), u.recorder]));
  const personNode = (user: string) => {
    const r = recorder.get(lower(user));
    return node(PERSON_HEAD + lower(user), r && r !== user ? `${r}（${user}）` : user, "人", { words: wordsOf(user, r) });
  };
  if (book) {
    const nodes = new Map<Team, TreeNode>();
    for (const t of book.teams) {
      const hint = [t.note, t.portal ? "メンバーはポータルのグループ" : ""].filter(Boolean).join("\n");
      nodes.set(t, node(TEAM_HEAD + t.name, t.name, "チーム", { ...(hint ? { hint } : {}), ...(!t.active ? { badge: "使用停止", tone: "warn" as const } : {}) }));
    }
    const sorted = [...book.teams].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || byText(a.name, b.name));
    for (const t of sorted) {
      // 輪になる親は上に出す
      let p = teamParent(book, t);
      for (let seen = new Set<Team>([t]), q = p; q; q = teamParent(book, q)) {
        if (seen.has(q)) { p = undefined; break; }
        seen.add(q);
      }
      if (p) nodes.get(p)!.children.push(nodes.get(t)!);
      else roots.push(nodes.get(t)!);
    }
    if (by === "person") for (const t of sorted) {
      const people = membersOf(book, t).sort(byText).map(personNode);
      nodes.get(t)!.children.push(...people);
    }
  }
  const index = book ? personIndex(book) : new Map<string, string>();
  const teamNames = new Map((book?.teams ?? []).map((t) => [lower(t.name), t.name]));
  // 自分（人）・自分のチーム（チーム）: 一番上に
  const mine = by === "person" ? myNames(book) : new Set(myTeams(book).flatMap((t) => teamsBelow(book!, t.name)).map((t) => lower(t.name)));
  if (meName && (by === "person" || mine.size)) {
    const recorderName = recorder.get(meName);
    const label = by === "person" ? `自分（${recorderName && recorderName !== meName ? recorderName : meName}）` : `自分のチーム（${myTeams(book).map((t) => t.name).join("・")}）`;
    roots.unshift(node(ME_KEY, label, by === "person" ? "人" : "チーム", { words: wordsOf("自分", meName, recorderName), hint: "閲覧者ごとに異なる（保存しても、開いた人の内容を表示）" }));
  }
  const hits = new Map<ValueCount, string[]>();
  for (const v of counts) {
    if (v.value === null || v.value === "") continue;
    const k = lower(v.value);
    const me = mine.has(by === "person" ? personName(v.value) : k) || mine.has(k) ? [ME_KEY] : [];
    let hit: string | undefined;
    if (by === "team") hit = teamNames.has(k) ? TEAM_HEAD + teamNames.get(k) : undefined;
    else hit = index.has(k) ? PERSON_HEAD + index.get(k) : undefined;
    if (hit) { hits.set(v, [hit, ...me]); continue; }
    const key = OTHER_TEAMS + v.value;
    if (!others.children.some((c) => c.key === key)) others.children.push(by === "person" ? { ...node(key, v.value, "人") } : node(key, v.value, ""));
    hits.set(v, [key, ...me]);
  }
  others.children.sort((a, b) => byText(a.label, b.label));
  if (others.children.length) roots.push(others);
  if (counts.some((v) => v.value === null || v.value === "") || keep.has(EMPTY_KEY)) roots.push(empty);
  tally(roots, counts, (v) => (v.value === null || v.value === "" ? [EMPTY_KEY] : hits.get(v) ?? []));
  return opts.all ? roots : prune(roots, keep);
}

/** チーム・人で絞る条件（大文字・小文字と前後の空白は区別しない）。 */
export function teamWhere(column: string, by: TeamBy, keys: string[], book: TeamBook | null): string {
  if (!column || !keys.length) return "";
  const c = quoteName(column);
  const parts: string[] = [];
  const want = new Set<string>();
  for (const k of keys) {
    if (k === EMPTY_KEY) parts.push(`(${c} IS NULL OR ${c} = '')`);
    else if (k === ME_KEY) {
      if (by === "person") for (const n of myNames(book)) want.add(n);
      else for (const t of myTeams(book)) for (const b of teamsBelow(book!, t.name)) want.add(lower(b.name));
      // ユーザー名が CORP\\name・name@corp で入っている行も
      if (by === "person" && meName) parts.push(`(LOWER(TRIM(${c})) LIKE ${sqlQuote(`%\\${meName}`)} OR LOWER(TRIM(${c})) LIKE ${sqlQuote(`${meName}@%`)})`);
    } else if (k.startsWith(OTHER_TEAMS)) want.add(lower(k.slice(OTHER_TEAMS.length)));
    else if (k.startsWith(PERSON_HEAD)) {
      const user = k.slice(PERSON_HEAD.length);
      want.add(lower(user));
      for (const u of book?.users ?? []) if (lower(u.user) === lower(user) && u.recorder) want.add(lower(u.recorder));
    } else if (k.startsWith(TEAM_HEAD) && book) {
      for (const t of teamsBelow(book, k.slice(TEAM_HEAD.length))) {
        if (by === "team") want.add(lower(t.name));
        else for (const m of membersOf(book, t)) {
          want.add(lower(m));
          for (const u of book.users) if (lower(u.user) === lower(m) && u.recorder) want.add(lower(u.recorder));
        }
      }
    }
  }
  want.delete("");
  if (want.size) parts.push(inList(`LOWER(TRIM(${c}))`, [...want].sort()));
  if (!parts.length) return "0";
  return orAll(parts);
}

/** 上の欄の言葉。 */
export function teamText(key: string, book: TeamBook | null): string {
  if (key === EMPTY_KEY) return "（空）";
  if (key === ME_KEY) return "自分";
  if (key.startsWith(TEAM_HEAD)) return key.slice(TEAM_HEAD.length);
  if (key.startsWith(PERSON_HEAD)) {
    const u = key.slice(PERSON_HEAD.length);
    return book?.users.find((x) => lower(x.user) === u)?.recorder || u;
  }
  if (key.startsWith(OTHER_TEAMS)) return key.slice(OTHER_TEAMS.length);
  return key;
}

// ---- イベント ------------------------------------------------------------------------------------------------

export interface EventRow { id: string; name: string; kind: string; status: string; start: number | null; end: number | null; note: string; shape: string }
/** said: 紐付けに付いた機密区分の文（なしは表の区分）。 */
export interface EventLink { event: string; type: string; item: string; said?: string }
export interface EventBook { events: EventRow[]; links: EventLink[] }

/** イベントで絞る見方: 紐付けた項目・期間と範囲・どちらか。 */
export type EventBy = "link" | "period" | "either";
export const EVENT_BY: [EventBy, string][] = [["link", "紐付けた項目"], ["period", "期間と範囲"], ["either", "紐付けか、期間と範囲"]];
/** 紐付けの項目の種類（TBL_EVENT_LINK の ITEM_TYPE）。 */
export const EVENT_ITEMS: [string, string][] = [["image", "画像"], ["observation", "観測記録"], ["request", "撮像依頼"], ["building", "建物"]];
export const EVENT_HEAD = "イベント:";
export const EVENT_KIND_HEAD = "種別:";

/** イベントの期間の日（始まり・終わり。終わりがなければ null = 今も）。 */
function eventDays(e: EventRow, dayOf: (ms: number) => string): [string | null, string | null] {
  return [e.start !== null ? dayOf(e.start) : null, e.end !== null ? dayOf(e.end) : null];
}

/** 値（紐付けの列・日・形）→ 当たるイベントの鍵。 */
export function eventMatcher(book: EventBook | null, by: EventBy, item: string, dayOf: (ms: number) => string): (v: ValueCount) => string[] {
  const linked = new Map<string, string[]>();
  for (const l of book?.links ?? []) if (l.type === item && l.item) linked.set(l.item.trim(), [...(linked.get(l.item.trim()) ?? []), l.event]);
  const events = book?.events ?? [];
  const byId = new Map(events.map((e) => [e.id, e]));
  return (v) => {
    const out = new Set<string>();
    if (by !== "period" && v.value) for (const id of linked.get(String(v.value).trim()) ?? []) if (byId.has(id)) out.add(EVENT_HEAD + id);
    if (by !== "link" && v.day) {
      const shapes = v.shape ? new Set(namedHits("event", v.shape)) : null;
      for (const e of events) {
        const [a, b] = eventDays(e, dayOf);
        if (a === null && b === null) continue;
        if ((a && v.day < a) || (b && v.day > b)) continue;
        if (e.shape && shapes && !shapes.has(e.id)) continue;
        out.add(EVENT_HEAD + e.id);
      }
    }
    return [...out];
  };
}

/** 種別 ▸ イベントの木（対応中を先に、始まりの新しい順）。 */
export function eventTree(book: EventBook | null, counts: ValueCount[], opts: { by?: EventBy; item?: string; all?: boolean; keep?: string[]; dayOf: (ms: number) => string }): TreeNode[] {
  if (!book) return [];
  const keep = new Set(opts.keep ?? []);
  const kinds = new Map<string, TreeNode>();
  const linkCount = new Map<string, Map<string, number>>();
  for (const l of book.links) {
    const m = linkCount.get(l.event) ?? new Map<string, number>();
    m.set(l.type, (m.get(l.type) ?? 0) + 1);
    linkCount.set(l.event, m);
  }
  const sorted = [...book.events].sort((a, b) => Number(b.status === "対応中") - Number(a.status === "対応中") || (b.start ?? 0) - (a.start ?? 0) || byText(a.name, b.name));
  for (const e of sorted) {
    let k = kinds.get(e.kind);
    if (!k) {
      k = node(EVENT_KIND_HEAD + e.kind, e.kind || "（種別なし）", e.kind ? "種別" : "");
      kinds.set(e.kind, k);
    }
    const [a, b] = eventDays(e, opts.dayOf);
    const links = EVENT_ITEMS.map(([t, l]) => [l, linkCount.get(e.id)?.get(t) ?? 0] as const).filter(([, n]) => n > 0).map(([l, n]) => `${l} ${n}`).join("・");
    const hint = [`期間 ${a ?? "？"}〜${b ?? ""}${e.status ? `（${e.status}）` : ""}`, links ? `紐付け ${links}` : "紐付けなし", e.shape ? "範囲あり" : "", e.note].filter(Boolean).join("\n");
    k.children.push(node(EVENT_HEAD + e.id, e.name || e.id, "イベント", { words: wordsOf(e.name, e.kind, e.note), hint, ...(e.status === "対応中" ? { badge: "対応中" } : {}) }));
  }
  // 種別は、対応中・新しいイベントのあるものから（種別なしは後ろ）
  const roots = [...kinds.values()].sort((x, y) => Number(x.key === EVENT_KIND_HEAD) - Number(y.key === EVENT_KIND_HEAD));
  const match = eventMatcher(book, opts.by ?? "link", opts.item ?? "observation", opts.dayOf);
  tally(roots, counts, match);
  return opts.all ? roots : prune(roots, keep);
}

/** イベントで絞る列（紐付けの列・日時の列・形の列。"" はなし）。 */
export interface EventColumns { link: string; time: string; shape: string }

/** イベントで絞る条件。紐付け: 紐付けの列がその種類の項目 ID。期間と範囲: 日時の列の日が期間の中で、形がイベントの範囲と重なる。 */
export function eventWhere(cols: EventColumns, by: EventBy, item: string, keys: string[], book: EventBook | null, dayOf: (ms: number) => string): string {
  if (!keys.length) return "";
  if (!book) return "0";
  const ids = new Set<string>();
  for (const k of keys) {
    if (k.startsWith(EVENT_HEAD)) ids.add(k.slice(EVENT_HEAD.length));
    else if (k.startsWith(EVENT_KIND_HEAD)) for (const e of book.events) if (e.kind === k.slice(EVENT_KIND_HEAD.length)) ids.add(e.id);
  }
  const events = book.events.filter((e) => ids.has(e.id));
  const parts: string[] = [];
  if (by !== "period" && cols.link) {
    const items = [...new Set(book.links.filter((l) => ids.has(l.event) && l.type === item && l.item).map((l) => l.item.trim()))].sort();
    if (items.length) parts.push(inList(`TRIM(${quoteName(cols.link)})`, items));
  }
  if (by !== "link" && cols.time) {
    const t = `substr(${quoteName(cols.time)}, 1, 10)`;
    for (const e of events) {
      const [a, b] = eventDays(e, dayOf);
      if (a === null && b === null) continue;
      const conds = [...(a ? [`${t} >= ${sqlQuote(a)}`] : []), ...(b ? [`${t} <= ${sqlQuote(b)}`] : [])];
      if (e.shape && cols.shape) conds.push(`MIKAGE_IN_SHAPES(${quoteName(cols.shape)}, ${sqlQuote(`event:${e.id}`)})`);
      parts.push(conds.length > 1 ? `(${conds.join(" AND ")})` : conds[0]);
    }
  }
  if (!parts.length) return "0";
  return orAll(parts);
}

/** 上の欄の言葉。 */
export function eventText(key: string, book: EventBook | null): string {
  if (key.startsWith(EVENT_HEAD)) return book?.events.find((e) => e.id === key.slice(EVENT_HEAD.length))?.name || key.slice(EVENT_HEAD.length);
  if (key.startsWith(EVENT_KIND_HEAD)) return key.slice(EVENT_KIND_HEAD.length) || "（種別なし）";
  return key;
}
