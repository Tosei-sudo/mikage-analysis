// 入力「共有の関心地域」の決まり（画面から離した純粋な関数。2026-12-19）: 一覧の絞り込み・並び・見直しの目印・
// 入力欄と、送る項目（変えたものだけ）。言葉は MIKAGE の「関心地域・地点 ▸ 共有」タブと同じ。
import { foldText } from "./trees";

/** MIKAGE の一覧の 1 件（mikage/input/org_areas/list・get の area）。 */
export interface OrgArea {
  key: string;
  oid: number | null;
  id: string;
  name: string;
  kana: string;
  aliases: string;
  use: string;
  kind: string;
  kindEn: string;
  country: string;
  category: string;
  parent: string;
  ownerGroup: string;
  priority: number | null;
  color: string;
  note: string;
  nameEn: string;
  active: boolean;
  updatedAt: number | null;
  updatedBy: string;
  interest: boolean;
  /** 形の言葉（「頂点 12」「3 か所・頂点 24」。形なしは「形なし」）。 */
  shape: string;
  /** 地図に出す色（地域の色、なければカテゴリーの色）。 */
  colorShown: string;
  requests?: { total: number; active: number; following: number };
  marks?: string[];
  /** 形（get・save の答えだけ。経度・緯度の閉じた輪）。 */
  rings?: number[][][];
}

export interface CategoryRow {
  id: string;
  name: string;
  depth: number;
  color: string;
  active: boolean;
}

/** 一覧の答え。 */
export interface OrgList {
  areas: OrgArea[];
  all: number;
  /** レイヤーにある項目の役割（ない項目の欄は出さない）。 */
  has: string[];
  editable: boolean;
  categories: CategoryRow[];
  countries: [string, string][];
  parents: [string, string][];
  teams: string[];
  problems: string[];
}

/** つながる撮像依頼（get の requests）。 */
export interface LinkedRequest {
  store: string;
  id: string;
  name: string;
  status: string;
  category: string;
  follow: boolean;
  updatedAt: number | null;
}

/** この地域の画像（images の答え）。 */
export interface AreaImages {
  last: { id: string; time: number; sensor: string; catalog: string } | null;
  recent: number;
  days: number;
  problems: string[];
}

/** 停止中（有効でない地域）の目印。見直しの目印と並べて出す。 */
export const STOPPED = "停止中";

/** 一覧の並び。 */
export type AreaSort = "name" | "stale" | "priority";
export const SORT_WORDS: Record<AreaSort, string> = { name: "名前順", stale: "更新の古い順", priority: "重要度順" };

/** 重要度の既定（空のとき: MIKAGE の PRIORITY_DEFAULT）。 */
export const PRIORITY_DEFAULT = 500;

/** 地域の目印（見直しの目印と、有効でなければ停止中）。 */
export const marksOf = (a: OrgArea): string[] => [...(a.marks ?? []), ...(a.active ? [] : [STOPPED])];

/** 一覧の絞り込み。 */
export interface AreaFilter {
  /** ほかのパネルの選択で絞った管理番号（選んでいなければ null）。 */
  scope: Set<string> | null;
  /** 打った言葉（名前・よみがな・別名・管理番号・英語の名前。幅・大文字小文字・かなを見ない）。 */
  find: string;
  /** この目印のあるものだけ（"" はすべて。"any" は目印のどれかがあるもの）。 */
  mark: string;
  /** 停止中も出す。 */
  stopped: boolean;
}

const upper = (s: string) => s.trim().toUpperCase();

/** 絞り込みに合うか（scope は大文字にした管理番号）。 */
export function areaShown(a: OrgArea, f: AreaFilter): boolean {
  if (f.scope && !(a.id && f.scope.has(upper(a.id)))) return false;
  const marks = marksOf(a);
  if (f.mark === STOPPED ? a.active : !f.stopped && !a.active) return false;
  if (f.mark === "any" ? !marks.length : f.mark && f.mark !== STOPPED && !marks.includes(f.mark)) return false;
  const words = foldText(f.find).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [a.name, a.kana, a.aliases, a.id, a.nameEn].map(foldText);
  return words.every((w) => hay.some((h) => h.includes(w)));
}

/** 一覧を絞り、並べる（管理番号の大文字・小文字は見ない）。 */
export function areasShown(list: OrgArea[], f: AreaFilter, sort: AreaSort): OrgArea[] {
  const scope = f.scope ? new Set([...f.scope].map(upper)) : null;
  return sortAreas(list.filter((a) => areaShown(a, { ...f, scope })), sort);
}

const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });

/** 並べる: 名前順（よみがな、なければ名前）・更新の古い順（更新日時なしが先）・重要度順（1 が最も高い。空は 500）。 */
export function sortAreas(list: OrgArea[], sort: AreaSort): OrgArea[] {
  const byName = (a: OrgArea, b: OrgArea) => collator.compare(a.kana || a.name, b.kana || b.name) || collator.compare(a.name, b.name);
  const out = [...list];
  if (sort === "stale") out.sort((a, b) => (a.updatedAt ?? -Infinity) - (b.updatedAt ?? -Infinity) || byName(a, b));
  else if (sort === "priority") out.sort((a, b) => (a.priority ?? PRIORITY_DEFAULT) - (b.priority ?? PRIORITY_DEFAULT) || byName(a, b));
  else out.sort(byName);
  return out;
}

/** 目印ごとの数（一覧の上の絞り込みの候補。多い順）。 */
export function markCounts(list: OrgArea[]): [string, number][] {
  const n = new Map<string, number>();
  for (const a of list) for (const m of marksOf(a)) n.set(m, (n.get(m) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]));
}

/** 依頼の数の言葉（「依頼 3（有効 2）」。なければ ""）。 */
export function requestsText(r: OrgArea["requests"]): string {
  if (!r || !r.total) return "";
  return `依頼 ${r.total}（有効 ${r.active}）`;
}

// ---- 入力欄 -----------------------------------------------------------------------------------------

/** 入力欄（文字のまま。重要度は空で既定）。 */
export interface AreaForm {
  oid: number | null;
  id: string;
  name: string;
  kana: string;
  aliases: string;
  use: string;
  kind: string;
  country: string;
  category: string;
  parent: string;
  ownerGroup: string;
  priority: string;
  color: string;
  note: string;
  nameEn: string;
  active: boolean;
}

/** 入力欄の項目（送る名前）→ レイヤーの項目の役割（ない項目は出さない・送らない）。 */
export const FORM_ROLES: Record<Exclude<keyof AreaForm, "oid">, string> = {
  id: "id", name: "name", kana: "kana", aliases: "alias", use: "use", kind: "kind", country: "country", category: "category",
  parent: "parent", ownerGroup: "ownerGroup", priority: "priority", color: "color", note: "note", nameEn: "nameEn", active: "active",
};

/** 新しい地域の欄（用途は関心地域・有効）。 */
export const blankForm = (): AreaForm => ({
  oid: null, id: "", name: "", kana: "", aliases: "", use: "関心地域", kind: "", country: "", category: "", parent: "", ownerGroup: "",
  priority: "", color: "", note: "", nameEn: "", active: true,
});

/** 地域 → 欄。 */
export const formOf = (a: OrgArea): AreaForm => ({
  oid: a.oid, id: a.id, name: a.name, kana: a.kana, aliases: a.aliases, use: a.use || "関心地域", kind: a.kind, country: a.country,
  category: a.category, parent: a.parent, ownerGroup: a.ownerGroup, priority: a.priority === null ? "" : String(a.priority), color: a.color,
  note: a.note, nameEn: a.nameEn, active: a.active,
});

/**
 * 送る項目（新しいときは書いたもの、直すときは変えたものだけ。レイヤーにない項目は送らない）。名前は必ず。
 * 重要度は数（空は null: 既定）。
 */
type FormKey = Exclude<keyof AreaForm, "oid">;
const norm = (v: string | boolean) => (typeof v === "string" ? v.trim() : v);
/** 欄に出す項目（名前はいつも。ほかはレイヤーにあるものだけ）。 */
const keysOf = (has: Set<string>) => (Object.keys(FORM_ROLES) as FormKey[]).filter((k) => k === "name" || has.has(FORM_ROLES[k]));

export function formChanges(f: AreaForm, was: OrgArea | null, has: Set<string>): Record<string, unknown> {
  const base = was ? formOf(was) : blankForm();
  const out: Record<string, unknown> = was && was.oid !== null ? { oid: was.oid } : {};
  for (const k of keysOf(has)) {
    const v = norm(f[k]);
    if (v === norm(base[k]) && k !== "name" && !(!was && (k === "use" || k === "active"))) continue;
    out[k] = k === "priority" ? (v === "" ? null : Number(v)) : v;
  }
  return out;
}

/** 欄の値を変えたか（形は別）。 */
export function formEdited(f: AreaForm, was: OrgArea | null, has: Set<string>): boolean {
  const base = was ? formOf(was) : blankForm();
  return keysOf(has).some((k) => norm(f[k]) !== norm(base[k]));
}

/** 欄の確かめ（保存の前。MIKAGE でも確かめる）。問題なしは ""。 */
export function formProblem(f: AreaForm, hasShape: boolean): string {
  if (!f.name.trim()) return "名前を入力";
  if (!hasShape) return "形が必要（地図のパネルで描く）";
  const p = f.priority.trim();
  if (p && !(/^\d+$/.test(p) && Number(p) >= 1 && Number(p) <= 1000)) return "重要度は 1〜1000（空なら 500）";
  if (f.color.trim() && !/^#[0-9a-f]{6}$/i.test(f.color.trim())) return "色は #rrggbb で指定（空ならカテゴリーの色）";
  return "";
}
