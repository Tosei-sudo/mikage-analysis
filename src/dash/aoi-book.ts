// AOI の名前を引く（SQL の IN_AOI・「AOI を選択」）: 共有の関心地域（名前・別名・管理番号。下の地域も）・管理番号リスト・国・カテゴリーと、
// 個人の関心地域・地点（登録した本人のものだけ）。DOM なし（単体テストが読む）。読むのは aoi-setup.ts。
import { type AoiFinder, type AoiHit, isWkt, splitAoi } from "../sql/aoi";
import { type Area, type AreaBook, AREA_HEAD, areaKey, areasOfKeys, listAreas } from "./places";
import { foldText } from "./trees";

/** 個人の関心地域・地点（自分の 1 件）。 */
export interface OwnPlace { id: string; name: string; kind: "area" | "point"; wkt: string }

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
    const hit = own.filter((p) => same(p.name) === same(name));
    return hit.length ? { label: `${OWN}:${hit[0].name}`, wkts: hit.map((p) => p.wkt).filter(Boolean) } : null;
  };
  return (item) => {
    const [, head, rest] = HEAD.exec(item) ?? [null, "", ""];
    const name = rest.trim();
    if (head === OWN) return mine(name) ?? (why.own || near(own.map((p) => p.name), name) || "個人の関心地域・地点は、登録した本人だけが使える");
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
      if (areas?.length) return { label: `${head}:${name}`, wkts: wktsOf(areas) };
    }
    const hit = book && areasNamed(book, item);
    if (hit?.length) return { label: hit[0].name || hit[0].id, wkts: wktsOf(areasOfKeys(book!, hit.map((a) => AREA_HEAD + areaKey(a)))) };
    const personal = mine(item);
    if (personal) return personal;
    if (why.shared) return why.shared;
    if (head === LIST) return near(book?.lists.map((l) => l.name) ?? [], name) || "見える管理番号リストにない";
    return near([...(book?.areas.map((a) => a.name) ?? []), ...own.map((p) => p.name)], head ? name : item);
  };
}

// ---- 選ぶ画面 ------------------------------------------------------------------------------------

/** 選んだ AOI の並びと、まわりの km（"" は 0）。 */
export interface AoiChoice { items: string[]; km: string }

export const choiceOf = (list: string, km = ""): AoiChoice => ({ items: splitAoi(list), km });
export const listText = (items: string[]): string => items.join(", ");

/** 共有の関心地域を並びに書く形（名前。同じ名前がほかにある・区切りや「:」の入った名前は管理番号）。 */
export function itemOf(book: AreaBook, a: Area): string {
  const hit = areasNamed(book, a.name);
  return !a.id || (a.name && !/[,、，:：()\n]/.test(a.name) && hit.length === 1 && hit[0] === a) ? a.name : a.id;
}

/** 並びの 1 つ → 選ぶ木の鍵（「地域:NA-000101」。共有の関心地域でなければ ""）。 */
export function keyOfItem(book: AreaBook | null, item: string): string {
  if (!book || isWkt(item) || HEAD.test(item)) return "";
  const hit = areasNamed(book, item);
  return hit.length === 1 ? AREA_HEAD + areaKey(hit[0]) : "";
}

/** 並びの 1 つを画面の言葉に（管理番号は名前に、描いた形は大きさで）。 */
export function itemText(book: AreaBook | null, item: string): string {
  if (isWkt(item)) return /^(MULTI)?POINT/i.test(item) ? "地図の点" : "地図の範囲";
  const key = keyOfItem(book, item);
  const a = key ? book!.areas.find((x) => AREA_HEAD + areaKey(x) === key) : undefined;
  return a?.name || item;
}
