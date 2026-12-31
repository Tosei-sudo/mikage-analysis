// AOI の名前を引く（SQL の IN_AOI・「AOI を選択」）: 共有の関心地域（名前・別名・管理番号。下の地域も）・管理番号リスト・国・カテゴリーと、
// 個人の関心地域・地点（登録した本人のものだけ）。DOM なし（単体テストが読む）。読むのは aoi-setup.ts。
import { type AoiFinder, type AoiHit, isWkt } from "../sql/aoi";
import { type Area, type AreaBook, AREA_HEAD, COUNTRY_HEAD, LIST_HEAD, areaKey, areaTree, areasOfKeys, listAreas } from "./places";
import { type TreeNode, foldText, wordsOf } from "./trees";

/** 個人の関心地域・地点（自分の 1 件）。 */
export interface OwnPlace { id: string; name: string; kind: "area" | "point"; wkt: string }

const OWN_TABLES = { area: "TBL_INTEREST_AREA", point: "TBL_INTEREST_POINT" } as const;
/** 個人の関心地域・地点の表。 */
export const tableOfOwn = (p: OwnPlace): string => OWN_TABLES[p.kind];
const AREAS = "TBL_NAMED_AREA";

/** 並びの 1 つの頭（「個人:見張り場所」）。頭のないものは、共有の関心地域、なければ個人の名前。 */
export const OWN = "個人";
export const LIST = "リスト";
export const COUNTRY = "国";
export const CATEGORY = "カテゴリー";
const HEAD = new RegExp(`^(${[OWN, LIST, COUNTRY, CATEGORY].join("|")})\\s*[:：]\\s*(.+)$`, "su");

/** 名前を比べる形（幅・大文字小文字・カタカナとひらがなを見ない。前後の空白も）。 */
const same = (text: string) => foldText(text).trim();
const wktsOf = (areas: Area[]) => areas.filter((a) => a.shape).map((a) => a.shape);

/** 管理番号・名前・別名（比べる形）→ 地域。 */
const indexes = new WeakMap<AreaBook, Map<string, Area[]>[]>();
function indexOf(book: AreaBook): Map<string, Area[]>[] {
  let index = indexes.get(book);
  if (!index) {
    index = [(a: Area) => [areaKey(a)], (a: Area) => [a.name], (a: Area) => a.aliases].map((of) => {
      const out = new Map<string, Area[]>();
      for (const a of book.areas) for (const k of new Set(of(a).map(same))) if (k) out.set(k, [...(out.get(k) ?? []), a]);
      return out;
    });
    indexes.set(book, index);
  }
  return index;
}

/** 共有の関心地域: 管理番号 → 名前 → 別名の順に、当たったもの（同じ名前がいくつかあれば、どれも）。 */
function areasNamed(book: AreaBook, text: string): Area[] {
  for (const by of indexOf(book)) {
    const hit = by.get(same(text));
    if (hit) return hit;
  }
  return [];
}

/** 似た名前（見つからないときの知らせ）。 */
function near(names: string[], text: string): string {
  const want = same(text);
  const like = [...new Set(names)].filter((x) => x && (same(x).includes(want) || (want.length > 1 && want.includes(same(x))))).slice(0, 3);
  return like.length ? `似た名前: ${like.join("・")}` : "";
}

/** 名前の引き方。why: 共有・個人の関心地域を読めなかった理由（""・なければ読めた）。 */
export function aoiFinder(book: AreaBook | null, own: OwnPlace[], why: { shared?: string; own?: string } = {}): AoiFinder {
  const mine = (name: string): AoiHit | null => {
    const named = own.filter((p) => same(p.name) === same(name));
    const hit = named.length ? named : own.filter((p) => p.id === name);
    return hit.length ? { label: `${OWN}:${hit[0].name}`, wkts: hit.map((p) => p.wkt).filter(Boolean), from: tableOfOwn(hit[0]) } : null;
  };
  return (item) => {
    const [, head, rest] = HEAD.exec(item) ?? [null, "", ""];
    const name = rest.trim();
    if (head === OWN) return mine(name) ?? (why.own || near(own.map((p) => p.name), name) || "個人の関心地域・地点は、登録者本人のみ使用可能");
    if (head && book) {
      let areas: Area[] | null = null;
      if (head === LIST) {
        const l = book.lists.find((x) => same(x.name) === same(name) || x.id === name);
        const keys = l && listAreas(book, l.id);
        areas = keys ? areasOfKeys(book, [...keys].map((k) => AREA_HEAD + k)) : null;
      } else if (head === COUNTRY) {
        const codes = book.countries.filter((c) => same(c.name) === same(name) || same(c.code) === same(name)).map((c) => c.code);
        areas = areasOfKeys(book, (codes.length ? codes : [name]).map((c) => `国:${c}`));
      } else areas = areasOfKeys(book, book.categories.filter((c) => same(c.name) === same(name) || same(c.id) === same(name)).map((c) => `カテゴリー:${c.id}`));
      if (areas?.length) return { label: `${head}:${name}`, wkts: wktsOf(areas), from: AREAS };
    }
    const hit = book && areasNamed(book, item);
    if (hit?.length) return { label: hit[0].name || hit[0].id, wkts: wktsOf(areasOfKeys(book!, hit.map((a) => AREA_HEAD + areaKey(a)))), from: AREAS };
    const personal = mine(item);
    if (personal) return personal;
    if (why.shared) return why.shared;
    if (head === LIST) return near(book?.lists.map((l) => l.name) ?? [], name) || "表示可能な管理番号リストになし";
    return near([...(book?.areas.map((a) => a.name) ?? []), ...own.map((p) => p.name)], head ? name : item);
  };
}

// ---- 選ぶ画面 ------------------------------------------------------------------------------------

/** 並びにそのまま書けない名前か（区切り・頭の「:」・括弧が入っている）。 */
const awkward = (name: string) => !name || /[,、，:：()\n]/.test(name);

/** 共有の関心地域を並びに書く形（名前。同じ名前がほかにある・区切りや「:」の入った名前は管理番号）。 */
export function itemOf(book: AreaBook, a: Area): string {
  const hit = areasNamed(book, a.name);
  return !a.id || (!awkward(a.name) && hit.length === 1 && hit[0] === a) ? a.name : a.id;
}

/** 個人の関心地域・地点の鍵の頭（その後ろは ID）。 */
export const OWN_HEAD = `${OWN}:`;
/** 木の見出し（選べない段）。 */
const caption = (label: string, children: TreeNode[]): TreeNode => ({ key: `見出し:${label}`, label, level: "", children, count: 0, all: 0, words: "", caption: true });
const leaf = (key: string, label: string, level: string, hint = "", ...words: string[]): TreeNode => (
  { key, label, level, children: [], count: 0, all: 0, words: wordsOf(label, ...words), ...(hint ? { hint } : {}) });

/** 選ぶ木（件数なし）: 共有の関心地域（国 ▸ 上位の地域 ▸ 地域）・管理番号リスト・個人の関心地域と地点。 */
export function aoiTree(book: AreaBook | null, own: OwnPlace[]): TreeNode[] {
  const shapes = new Set(book?.areas.filter((a) => a.shape).map((a) => AREA_HEAD + areaKey(a)));
  // 自分にも下にも形のない地域は、選んでも何も当たらない
  const mark = (n: TreeNode): boolean => {
    const below = n.children.map(mark).some(Boolean);
    const has = shapes.has(n.key) || below;
    if (!has && n.key.startsWith(AREA_HEAD)) Object.assign(n, { badge: "形なし", tone: "warn" });
    if (n.key === COUNTRY_HEAD) n.caption = true; // 国のない地域の段
    return has;
  };
  const areas = book?.areas.length ? areaTree(book, [], { all: true }) : [];
  areas.forEach(mark);
  const lists = (book?.lists ?? []).map((l) => leaf(LIST_HEAD + l.id, l.name, `${l.items.length.toLocaleString("ja-JP")} 件`, l.share ? `公開 ${l.share}${l.team ? `（${l.team}）` : ""}` : "", l.team));
  const mine = own.map((p) => leaf(OWN_HEAD + p.id, p.name, p.kind === "point" ? "地点" : "地域"));
  return [["共有の関心地域", areas], ["管理番号リスト", lists], ["個人の関心地域・地点", mine]]
    .filter(([, list]) => list.length).map(([label, list]) => caption(label as string, list as TreeNode[]));
}

/** 木の鍵 → 並びに書く形（選べない鍵は ""）。 */
export function itemOfKey(book: AreaBook | null, own: OwnPlace[], key: string): string {
  if (key.startsWith(OWN_HEAD)) {
    const p = own.find((x) => OWN_HEAD + x.id === key);
    return p ? `${OWN}:${awkward(p.name) ? p.id : p.name}` : "";
  }
  if (!book) return "";
  if (key.startsWith(AREA_HEAD)) {
    const a = book.areas.find((x) => AREA_HEAD + areaKey(x) === key);
    return a ? itemOf(book, a) : "";
  }
  if (key.startsWith(LIST_HEAD)) {
    const l = book.lists.find((x) => LIST_HEAD + x.id === key);
    return l ? `${LIST}:${awkward(l.name) || book.lists.some((x) => x !== l && same(x.name) === same(l.name)) ? l.id : l.name}` : "";
  }
  if (key.startsWith(COUNTRY_HEAD) && key !== COUNTRY_HEAD) {
    const code = key.slice(COUNTRY_HEAD.length);
    const c = book.countries.find((x) => x.code === code);
    return `${COUNTRY}:${!c || awkward(c.name) ? code : c.name}`;
  }
  return "";
}

/** 並びの 1 つ → 木の鍵（描いた形・木にないものは ""）。 */
export function keyOfItem(book: AreaBook | null, own: OwnPlace[], item: string): string {
  if (isWkt(item)) return "";
  const [, head, rest] = HEAD.exec(item) ?? [null, "", ""];
  const name = rest.trim();
  const mine = (text: string) => own.find((p) => same(p.name) === same(text) || p.id === text);
  if (head === OWN) {
    const p = mine(name);
    return p ? OWN_HEAD + p.id : "";
  }
  if (head === LIST) {
    const l = book?.lists.find((x) => x.id === name) ?? book?.lists.find((x) => same(x.name) === same(name));
    return l ? LIST_HEAD + l.id : "";
  }
  if (head === COUNTRY) {
    const c = book?.countries.find((x) => same(x.name) === same(name) || same(x.code) === same(name));
    return COUNTRY_HEAD + (c?.code ?? name);
  }
  if (head) return "";
  const hit = book ? areasNamed(book, item) : [];
  if (hit.length) return hit.length === 1 ? AREA_HEAD + areaKey(hit[0]) : "";
  const p = mine(item);
  return p ? OWN_HEAD + p.id : "";
}

/** 並びの 1 つの、画面の言葉と種類（「横須賀港」共有・「自分の見張り場所」個人・「描いた範囲」地図）。 */
export function itemText(book: AreaBook | null, own: OwnPlace[], item: string): { name: string; kind: string } {
  if (isWkt(item)) return { name: /^(MULTI)?POINT/i.test(item) ? "描いた点" : "描いた範囲", kind: "地図" };
  const key = keyOfItem(book, own, item);
  if (key.startsWith(OWN_HEAD)) return { name: own.find((p) => OWN_HEAD + p.id === key)?.name ?? item, kind: OWN };
  if (key.startsWith(LIST_HEAD)) return { name: book?.lists.find((l) => LIST_HEAD + l.id === key)?.name ?? item, kind: LIST };
  if (key.startsWith(AREA_HEAD)) return { name: book?.areas.find((a) => AREA_HEAD + areaKey(a) === key)?.name || item, kind: "共有" };
  const m = HEAD.exec(item);
  return m ? { name: m[2], kind: m[1] } : { name: item, kind: "" };
}
