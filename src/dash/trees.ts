// MIKAGE の条件のパネル（分類のツリー・衛星）の木と絞り方。MIKAGE の基礎情報（分類体系・分類の既知の個体・衛星カタログ・
// 衛星名の対応表・衛星の障害情報）とデータの値から作る。基礎情報がなければデータの値だけで（分類は「 > 」で段に分ける）。
// 言葉と決まりは MIKAGE（QGIS_SKYWATCH）の core/obs/taxonomy.py・core/plan/kinds.py・core/plan/names.py に合わせる。
// DOM なし（単体テストが読む）。
import { nameKey, quoteName, sqlQuote } from "../sql/text";
import { SAT_KIND_HEAD, SAT_OF_KIND_HEAD, SAT_SERIES_HEAD, SERIES_OF_KIND_HEAD, emptySql, isListColumn, requestColumns } from "../sql/keys";
import { partsOf } from "../core/zone";
import { type SelectorMode, type SelectorSpec, newSelector } from "./model";

export { nameKey };

/** 分類の段の区切り（MIKAGE が書く形）。読むときは › ＞ も区切り。 */
export const SEP = " > ";
const SPLIT = /\s*[>›＞]\s*/;

export const pathOf = (kind: string): string[] => String(kind ?? "").split(SPLIT).map((s) => s.trim()).filter(Boolean);
export const kindOf = (path: string[]): string => path.join(SEP);

/** 空の値（分類なし・衛星名なし）を選ぶ鍵。 */
export const EMPTY_KEY = "（空）";
/** 個体の鍵の頭（その後ろは個体 ID）。 */
export const MEMBER_HEAD = "個体:";

export interface TreeNode {
  /** 選ぶときの鍵（共有のリンクにもそのまま）。 */
  key: string;
  label: string;
  /** 段の名前（大分類・種別・級、個体は艦名・機番。"" はなし）。 */
  level: string;
  children: TreeNode[];
  /** 自分と下の件数（ほかの条件で絞ったあと）。 */
  count: number;
  /** 自分と下の件数（絞る前）。 */
  all: number;
  /** 印（障害中など）。 */
  badge?: string;
  tone?: "warn" | "bad";
  /** ポインターで出す説明。 */
  hint?: string;
  /** 検索で見る言葉（名前・別名。比べる形）。 */
  words: string;
  /** 見出しだけ（選べない段）。 */
  caption?: boolean;
}

/** データの値ごとの件数（selectorSql の答えの行）。 */
export interface ValueCount {
  value: string | null;
  /** 個体 ID（分類のツリーで個体の列があるとき）。 */
  member?: string | null;
  /** 個体の名前（データの名前の列）。 */
  name?: string | null;
  /** 日（イベントの期間で絞るとき。日時の列の YYYY-MM-DD）と形（WKT）。 */
  day?: string | null;
  shape?: string | null;
  count: number;
  all: number;
}


const byLabel = (a: TreeNode, b: TreeNode) => a.label.localeCompare(b.label, "ja");

function sumUp(n: TreeNode): void {
  for (const c of n.children) {
    sumUp(c);
    n.count += c.count;
    n.all += c.all;
  }
}

/** 件数 0 の枝を落とす（keep の鍵は残す）。 */
function prune(nodes: TreeNode[], keep: Set<string>): TreeNode[] {
  return nodes.flatMap((n) => {
    const children = prune(n.children, keep);
    return n.all > 0 || children.length || keep.has(n.key) ? [{ ...n, children }] : [];
  });
}

// ---- 分類のツリー ----------------------------------------------------------------------------------------

export interface TaxClass {
  path: string[];
  /** 分類 ID（CLASS_ID。組織の紐付けが指す。なしは ""）。 */
  id: string;
  /** 根からの段の名前（この分類が決めていれば）。 */
  levels: string[] | null;
  /** levels のうち、上の分類の名前を付けて呼ぶ段（「〇〇級 改良型」。obs/title.ts）。 */
  parentNameLevels?: string[];
  /** 個体の名前の見出し（艦名・機番）。 */
  nameLabel: string;
  order: number;
  /** 諸元（項目 → 値）と全長（m）。個体・分類のカードに出す。 */
  specs?: Record<string, string>;
  length?: number | null;
}
export interface TaxMember {
  id: string;
  path: string[];
  name: string;
  aliases: string[];
  order: number;
  specs?: Record<string, string>;
  length?: number | null;
}
export interface TaxonomyMaster {
  classes: TaxClass[];
  members: TaxMember[];
}

/** 読み込んだ分類体系の行 → 分類（MIKAGE の stores.py の _taxon_of_row の形。#諸元項目 の行は分類でない）。 */
export function taxClassOf(a: { path: unknown; id?: unknown; levels?: unknown; parentNameLevels?: unknown; nameLabel?: unknown; order?: unknown }, i: number): TaxClass | null {
  const text = String(a.path ?? "").trim();
  if (!text || text === "#諸元項目") return null;
  const levels = splitList(a.levels);
  const above = splitList(a.parentNameLevels).filter((x) => levels.includes(x));
  const order = Number(a.order);
  return {
    path: pathOf(text), id: String(a.id ?? "").trim(), levels: levels.length ? levels : null, ...(above.length ? { parentNameLevels: above } : {}), nameLabel: String(a.nameLabel ?? "").trim(),
    order: Number.isFinite(order) && a.order !== null && a.order !== "" ? order : i,
  };
}

/** 一覧の値（読点・カンマ区切り）。 */
export function splitList(v: unknown): string[] {
  return String(v ?? "").split(/[,、，;；]/).map((x) => x.trim()).filter(Boolean);
}

/** 段の名前（自分か上の分類が決めた段の名前の depth 番目。MIKAGE の level_name）。 */
function levelName(byKind: Map<string, TaxClass>, path: string[], depth: number): string {
  for (let i = path.length; i > 0; i--) {
    const c = byKind.get(kindOf(path.slice(0, i)));
    if (c?.levels) return c.levels[depth] ?? "";
  }
  return "";
}

/** 個体の名前の見出し（自分か上の分類の。なしは「個体」）。 */
function nameLabelOf(byKind: Map<string, TaxClass>, path: string[]): string {
  for (let i = path.length; i > 0; i--) {
    const c = byKind.get(kindOf(path.slice(0, i)));
    if (c?.nameLabel) return c.nameLabel;
  }
  return "個体";
}

/** 道 path が top かその下か。 */
export const atOrBelow = (path: string[], top: string[]) => top.length <= path.length && top.every((x, i) => path[i] === x);

/** 段の見出しになりうる言葉すべて（大分類・各段の名前・個体の名前の見出し）。見出しの幅をそろえる（MIKAGE の level_captions）。 */
export function levelCaptions(master: TaxonomyMaster | null): string[] {
  const out = new Set<string>(["大分類", "個体"]);
  for (const c of master?.classes ?? []) {
    for (const l of c.levels ?? []) if (l) out.add(l);
    if (c.nameLabel) out.add(c.nameLabel);
    for (let d = 1; d <= c.path.length; d++) if (!c.levels?.[d]) out.add(`第 ${d + 1} 階層`);
  }
  return [...out];
}

/**
 * 分類のツリー（大分類 ▸ 分類 ▸ … ▸ 個体）。件数は自分と下の分。all: 分類体系の分類・個体を件数 0 でも出す。
 * keep: 選んでいる鍵（件数 0 でも残す）。scope: 組織で絞っているとき、その組織のもの（紐付いた分類とその下・個体）と
 * 絞ったあとの件数のあるものだけ（観測記録ドックの「組織」と同じ）。
 */
export function taxonomyTree(master: TaxonomyMaster | null, counts: ValueCount[], opts: { all?: boolean; keep?: string[]; scope?: OrgScope | null } = {}): TreeNode[] {
  const byKind = new Map<string, TaxClass>();
  for (const c of master?.classes ?? []) if (c.path.length && !byKind.has(kindOf(c.path))) byKind.set(kindOf(c.path), c);
  const members = new Map((master?.members ?? []).map((m) => [m.id, m]));
  const order = new Map<string, number>();
  [...byKind.values()].forEach((c) => order.set(kindOf(c.path), c.order));
  for (const m of master?.members ?? []) order.set(MEMBER_HEAD + m.id, m.order);
  const nodes = new Map<string, TreeNode>();
  const roots: TreeNode[] = [];
  const ensure = (path: string[]): TreeNode => {
    const key = kindOf(path);
    let n = nodes.get(key);
    if (n) return n;
    n = { key, label: path[path.length - 1], level: levelName(byKind, path, path.length - 1), children: [], count: 0, all: 0, words: wordsOf(path[path.length - 1]) };
    nodes.set(key, n);
    if (path.length === 1) roots.push(n);
    else ensure(path.slice(0, -1)).children.push(n);
    return n;
  };
  const memberNode = (path: string[], id: string, name: string): TreeNode => {
    const key = MEMBER_HEAD + id;
    let n = nodes.get(key);
    if (n) return n;
    const m = members.get(id);
    const at = m?.path.length ? m.path : path;
    n = {
      key, label: m?.name || name || id, level: nameLabelOf(byKind, at), children: [], count: 0, all: 0,
      words: wordsOf(m?.name || name, ...(m?.aliases ?? [])),
      ...(m?.aliases.length ? { hint: `別名: ${m.aliases.join("、")}` } : {}),
    };
    nodes.set(key, n);
    if (at.length) ensure(at).children.push(n);
    else roots.push(n);
    return n;
  };
  const scope = opts.scope ?? null;
  if (opts.all) {
    for (const c of byKind.values()) ensure(c.path);
    for (const m of master?.members ?? []) if (m.id && m.path.length) memberNode(m.path, m.id, m.name);
  } else if (scope) {
    // 組織のもの: 紐付いた分類とその下（ほかの組織に紐付いた分類は除く）、個体・対象物の分類、個体（データになくても）
    for (const c of byKind.values()) if (usesClass(scope, c.path) || scope.holding.some((h) => kindOf(h) === kindOf(c.path))) ensure(c.path);
    for (const m of master?.members ?? []) if (m.id && m.path.length && keepsMember(scope, m.id, m.path)) memberNode(m.path, m.id, m.name);
  }
  let empty: TreeNode | null = null;
  for (const v of counts) {
    const path = v.value === null ? [] : pathOf(v.value);
    let n: TreeNode;
    if (v.member) n = memberNode(path, String(v.member), String(v.name ?? ""));
    else if (path.length) n = ensure(path);
    else {
      empty ??= { key: EMPTY_KEY, label: "（分類なし）", level: "", children: [], count: 0, all: 0, words: "" };
      n = empty;
    }
    n.count += v.count;
    n.all += v.all;
  }
  const sortDeep = (list: TreeNode[]) => {
    list.sort((a, b) => {
      const x = order.get(a.key);
      const y = order.get(b.key);
      if (x !== undefined && y !== undefined && x !== y) return x - y;
      if (x !== undefined && y === undefined) return -1;
      if (x === undefined && y !== undefined) return 1;
      // 個体は分類の後ろ
      const am = a.key.startsWith(MEMBER_HEAD);
      const bm = b.key.startsWith(MEMBER_HEAD);
      if (am !== bm) return am ? 1 : -1;
      return byLabel(a, b);
    });
    for (const n of list) sortDeep(n.children);
  };
  sortDeep(roots);
  if (empty) roots.push(empty);
  for (const r of roots) sumUp(r);
  if (opts.all) return roots;
  const keep = new Set(opts.keep ?? []);
  if (!scope) return prune(roots, keep);
  // 組織で絞っているとき: 組織のもの（紐付け）か、組織で絞ったあとの件数があるもの
  const ofOrg = (n: TreeNode): boolean => {
    if (n.key === EMPTY_KEY) return false;
    if (n.key.startsWith(MEMBER_HEAD)) {
      const id = n.key.slice(MEMBER_HEAD.length);
      return keepsMember(scope, id, members.get(id)?.path ?? []);
    }
    return keepsClass(scope, pathOf(n.key));
  };
  const narrow = (list: TreeNode[]): TreeNode[] => list.flatMap((n) => {
    const children = narrow(n.children);
    return n.count > 0 || children.length || keep.has(n.key) || ofOrg(n) ? [{ ...n, children }] : [];
  });
  return narrow(roots);
}

/** 鍵のうち、上の分類も選んでいるもの（その分類に含まれる）を落とす。 */
export function topKeys(keys: string[], memberPath: (id: string) => string[] | null = () => null): string[] {
  const all = [...new Set(keys)];
  const classes = all.filter((k) => k !== EMPTY_KEY && !k.startsWith(MEMBER_HEAD)).map(pathOf);
  /** path が選んだ分類の下か（strict: 同じ分類は除く）。 */
  const covered = (path: string[], strict: boolean) => classes.some((p) => (strict ? p.length < path.length : p.length <= path.length) && p.every((s, i) => path[i] === s));
  return all.filter((k) => {
    if (k === EMPTY_KEY) return true;
    if (k.startsWith(MEMBER_HEAD)) {
      const p = memberPath(k.slice(MEMBER_HEAD.length));
      return !p || !covered(p, false);
    }
    return !covered(pathOf(k), true);
  });
}

/**
 * 分類で絞る SQL の条件（"" は絞らない）。分類はその分類と下のすべて（種別が「船舶 > 支援船」か「船舶 > 支援船 > …」）、
 * 個体は個体の列の ID、（分類なし）は空の種別。
 */
export function taxonomyWhere(column: string, memberColumn: string, keys: string[], memberPath?: (id: string) => string[] | null): string {
  if (!column) return "";
  const c = quoteName(column);
  const parts: string[] = [];
  const ids: string[] = [];
  for (const k of topKeys(keys, memberPath)) {
    if (k === EMPTY_KEY) parts.push(`(${c} IS NULL OR ${c} = '')`);
    else if (k.startsWith(MEMBER_HEAD)) {
      if (memberColumn) ids.push(k.slice(MEMBER_HEAD.length));
    } else {
      const kind = kindOf(pathOf(k));
      parts.push(`(${c} = ${sqlQuote(kind)} OR instr(${c}, ${sqlQuote(kind + SEP)}) = 1)`);
    }
  }
  if (ids.length) parts.push(ids.length === 1 ? `${quoteName(memberColumn)} = ${sqlQuote(ids[0])}` : `${quoteName(memberColumn)} IN (${ids.map(sqlQuote).join(", ")})`);
  return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0] ?? "";
}

/** 上の欄の言葉（分類は最後の段、個体は名前）。 */
export function taxonomyText(key: string, memberName: (id: string) => string | null = () => null): string {
  if (key === EMPTY_KEY) return "（分類なし）";
  if (key.startsWith(MEMBER_HEAD)) return memberName(key.slice(MEMBER_HEAD.length)) ?? "個体";
  const p = pathOf(key);
  return p[p.length - 1] ?? key;
}

// ---- 組織で絞る（観測記録ドックの「組織」と同じ。MIKAGE の core/obs/org_scope.py） -----------------------------------

/** 組織の鍵の頭（その後ろは組織 ID）。分類の鍵といっしょに選ぶ（組織のものに絞り、分類を選べば両方）。 */
export const ORG_HEAD = "組織:";

export interface Org {
  id: string;
  name: string;
  kana: string;
  aliases: string[];
  /** 上位の組織の ID（"" はいちばん上）。 */
  parent: string;
  active: boolean;
  order: number | null;
}
/** 組織の紐付け（TBL_ORG_LINK の 1 行）。type は member・class・thing・observation など。 */
export interface OrgLink {
  org: string;
  type: string;
  item: string;
  /** いつから・いつまで（ミリ秒。いつまでは、その日を含む。なしは null）。 */
  start: number | null;
  end: number | null;
}
export interface OrgBook {
  orgs: Org[];
  links: OrgLink[];
}

const lower = (id: string) => (id ?? "").toLowerCase();

export const orgFind = (book: OrgBook, id: string): Org | undefined => book.orgs.find((o) => lower(o.id) === lower(id));

/** 組織と、その上の組織（近い順。輪になっていれば止める）。 */
export function orgChain(book: OrgBook, id: string): Org[] {
  const out: Org[] = [];
  const seen = new Set<string>();
  for (let o = orgFind(book, id); o && !seen.has(lower(o.id)); o = o.parent ? orgFind(book, o.parent) : undefined) {
    seen.add(lower(o.id));
    out.push(o);
  }
  return out;
}

/** 組織とその下の組織の ID（小文字）。 */
export function orgBelow(book: OrgBook, id: string): Set<string> {
  const out = new Set<string>([lower(id)]);
  for (let grew = true; grew;) {
    grew = false;
    for (const o of book.orgs) if (o.parent && out.has(lower(o.parent)) && !out.has(lower(o.id))) { out.add(lower(o.id)); grew = true; }
  }
  return out;
}

/** 組織の木の順（同じ上位の中は表示順、なければ後ろでよみがな順）と深さ。wanted: 出すもの（とその上）。 */
export function orgTree(book: OrgBook, wanted?: (o: Org) => boolean): { org: Org; depth: number }[] {
  let keep: Set<string> | null = null;
  if (wanted) {
    keep = new Set();
    for (const o of book.orgs) if (wanted(o)) for (const x of orgChain(book, o.id)) keep.add(lower(x.id));
  }
  const ids = new Set(book.orgs.map((o) => lower(o.id)));
  const sort = (a: Org, b: Org) => (a.order ?? Infinity) - (b.order ?? Infinity) || (a.kana || a.name).localeCompare(b.kana || b.name, "ja");
  const out: { org: Org; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    const list = book.orgs.filter((o) => (keep ? keep.has(lower(o.id)) : true) && !seen.has(lower(o.id))
      && (parent === null ? !o.parent || !ids.has(lower(o.parent)) : lower(o.parent) === parent)).sort(sort);
    for (const o of list) {
      if (seen.has(lower(o.id))) continue;
      seen.add(lower(o.id));
      out.push({ org: o, depth });
      walk(lower(o.id), depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** 分類体系のもの（個体・分類）か対象物に紐付いた組織と、その上の組織（小文字の ID）: 「組織」で選べる組織。 */
export function orgsWithClasses(book: OrgBook, master: TaxonomyMaster | null): Set<string> {
  const memberIds = new Set((master?.members ?? []).map((m) => m.id).filter(Boolean));
  const classIds = new Set((master?.classes ?? []).map((c) => c.id).filter(Boolean));
  const out = new Set<string>();
  for (const x of book.links) {
    if ((x.type === "member" && memberIds.has(x.item)) || (x.type === "class" && classIds.has(x.item)) || x.type === "thing") {
      for (const o of orgChain(book, x.org)) out.add(lower(o.id));
    }
  }
  return out;
}

/** 紐付けの期間（いつから・いつまで。なしは null）。 */
export interface LinkWindow {
  start: number | null;
  end: number | null;
}

/** 組織（とその下の組織）が持つ分類体系のもの（MIKAGE の OrgScope）。紐付けの期間はデータの日時で見る（orgWhere）。 */
export interface OrgScope {
  id: string;
  /** 紐付いた分類（ITEM_TYPE class）: その分類と下（apart の分類から下は除く）。 */
  linked: { path: string[]; win: LinkWindow }[];
  /** 紐付いた分類の言葉（kindOf）。 */
  linkedKinds: Set<string>;
  /** 紐付いた分類より下で、ほかの組織に紐付いた分類（言葉 → 期間）。いちばん近い分類の紐付けが先（MIKAGE の OrgScope.apart）。 */
  apart: Map<string, { path: string[]; wins: LinkWindow[] }>;
  /** 紐付いた個体の分類（ボタンで出す）。 */
  holding: string[][];
  /** 紐付いた個体（個体 ID → 期間）。 */
  members: Map<string, LinkWindow[]>;
  /** 紐付いた対象物（OBJECT_ID → 期間）。 */
  things: Map<string, LinkWindow[]>;
  /** 紐付いた観測記録（OBS_ID。例外の記録）。 */
  records: Set<string>;
  /** 紐付いた分類の個体のうち、ほかの組織に紐付いたもの（個体の紐付けが先）。 */
  elsewhere: Set<string>;
}

/** 組織 orgId（とその下）の持つもの。組織がなければ null。 */
export function orgScope(book: OrgBook, orgId: string, master: TaxonomyMaster | null): OrgScope | null {
  if (!orgFind(book, orgId)) return null;
  const ids = orgBelow(book, orgId);
  const byClass = new Map((master?.classes ?? []).filter((c) => c.id).map((c) => [c.id, c.path]));
  const byMember = new Map((master?.members ?? []).map((m) => [m.id, m]));
  const scope: OrgScope = { id: orgId, linked: [], linkedKinds: new Set(), apart: new Map(), holding: [], members: new Map(), things: new Map(), records: new Set(), elsewhere: new Set() };
  const add = (map: Map<string, LinkWindow[]>, k: string, w: LinkWindow) => map.set(k, [...(map.get(k) ?? []), w]);
  for (const x of book.links) {
    if (!ids.has(lower(x.org)) || !x.item) continue;
    const win = { start: x.start, end: x.end };
    if (x.type === "class") {
      const path = byClass.get(x.item);
      if (path?.length) { scope.linked.push({ path, win }); scope.linkedKinds.add(kindOf(path)); }
    } else if (x.type === "member") {
      add(scope.members, x.item, win);
      const m = byMember.get(x.item);
      if (m?.path.length && !scope.holding.some((h) => kindOf(h) === kindOf(m.path))) scope.holding.push(m.path);
    } else if (x.type === "thing") add(scope.things, x.item, win);
    else if (x.type === "observation") scope.records.add(x.item);
  }
  if (scope.linked.length) {
    for (const x of book.links) {
      const path = x.type === "class" && !ids.has(lower(x.org)) ? byClass.get(x.item) : undefined;
      if (!path || !scope.linked.some((l) => below(path, l.path))) continue;
      const a = scope.apart.get(kindOf(path)) ?? { path, wins: [] };
      a.wins.push({ start: x.start, end: x.end });
      scope.apart.set(kindOf(path), a);
    }
    const linkedMembers = new Set(book.links.filter((x) => x.type === "member").map((x) => x.item));
    for (const m of master?.members ?? []) {
      if (!scope.members.has(m.id) && linkedMembers.has(m.id) && scope.linked.some((l) => atOrBelow(m.path, l.path))) scope.elsewhere.add(m.id);
    }
  }
  return scope;
}

/** path が top の下か（同じ分類は除く）。 */
const below = (path: string[], top: string[]) => path.length > top.length && atOrBelow(path, top);

/** 組織の使う分類か: 上へたどって、いちばん近い紐付けのある分類が、この組織に紐付いている（期間は見ない）。 */
export function usesClass(scope: OrgScope, path: string[]): boolean {
  if (!scope.linked.length) return false;
  for (let d = path.length; d > 0; d--) {
    const kind = kindOf(path.slice(0, d));
    if (scope.linkedKinds.has(kind)) return true;
    if (scope.apart.has(kind)) return false;
  }
  return false;
}

/** 分類を出すか: 組織のものがその分類か下にある、または組織の使う分類。 */
export function keepsClass(scope: OrgScope, path: string[]): boolean {
  if (!path.length) return true;
  return scope.linked.some((l) => atOrBelow(l.path, path)) || scope.holding.some((h) => atOrBelow(h, path)) || usesClass(scope, path);
}

/** 個体を出すか: 組織に紐付いた個体、または紐付けのない個体で、組織の使う分類のもの。 */
export function keepsMember(scope: OrgScope, id: string, path: string[]): boolean {
  if (scope.members.has(id)) return true;
  if (scope.elsewhere.has(id)) return false;
  return usesClass(scope, path);
}

export const scopeIsEmpty = (s: OrgScope) => !s.linked.length && !s.holding.length && !s.members.size && !s.things.size && !s.records.size;

/** 組織で絞るときに見るデータの列（分類・個体・対象物・記録・日時。ないものは ""）。 */
export interface OrgColumns {
  kind: string;
  member: string;
  thing: string;
  record: string;
  time: string;
}

/**
 * 組織で絞る SQL の条件: 紐付いた個体・対象物・記録、紐付いた分類とその下（ほかの組織の個体と、下でほかの組織に紐付いた分類は
 * 除く。記録の組織は、いちばん近い分類の紐付けで決まる）。日時の列があれば紐付けの期間の中の記録だけ（観測記録の組織は撮像日時を含む紐付けで決まる）。何もなければ "0"（当たらない）。
 */
export function orgWhere(scope: OrgScope, cols: OrgColumns, dayOf: (ms: number) => string, master: TaxonomyMaster | null = null): string {
  const memberPaths = new Map((master?.members ?? []).map((m) => [m.id, m.path]));
  const t = cols.time ? `substr(${quoteName(cols.time)}, 1, 10)` : "";
  const within = (w: LinkWindow) => (t ? [...(w.start !== null ? [`${t} >= ${sqlQuote(dayOf(w.start))}`] : []), ...(w.end !== null ? [`${t} <= ${sqlQuote(dayOf(w.end))}`] : [])] : []);
  const parts: string[] = [];
  /** 列 column の値 → 期間ごとにまとめた条件。 */
  const byWindow = (column: string, map: Map<string, LinkWindow[]>) => {
    if (!column || !map.size) return;
    const groups = new Map<string, { conds: string[]; ids: string[] }>();
    for (const [id, wins] of map) {
      // 期間のどれか（期間なしがあれば、いつでも）
      const conds = wins.some((w) => !within(w).length) ? [] : wins.length === 1 ? within(wins[0]) : [`(${wins.map((w) => within(w).join(" AND ")).join(" OR ")})`];
      const k = conds.join(" AND ");
      const g = groups.get(k) ?? { conds, ids: [] };
      g.ids.push(id);
      groups.set(k, g);
    }
    const c = quoteName(column);
    for (const g of groups.values()) {
      const hit = g.ids.length === 1 ? `${c} = ${sqlQuote(g.ids[0])}` : `${c} IN (${g.ids.map(sqlQuote).join(", ")})`;
      parts.push(g.conds.length ? `(${[hit, ...g.conds].join(" AND ")})` : hit);
    }
  };
  byWindow(cols.member, scope.members);
  if (cols.kind) {
    const c = quoteName(cols.kind);
    const m = cols.member ? quoteName(cols.member) : "";
    const inKind = (kind: string) => `(${c} = ${sqlQuote(kind)} OR instr(${c}, ${sqlQuote(kind + SEP)}) = 1)`;
    /** ほかの組織の分類の記録（その紐付けの期間の中）。日時のない記録は、期間のある紐付けに当たらない。 */
    const ofOthers = (a: { path: string[]; wins: LinkWindow[] }) => {
      const wins = a.wins.map((w) => within(w).join(" AND "));
      return wins.includes("") ? inKind(kindOf(a.path)) : `(${inKind(kindOf(a.path))} AND COALESCE(${wins.join(" OR ")}, 0))`;
    };
    for (const l of scope.linked) {
      // ほかの組織に紐付いたこの分類の個体は除く
      const away = m ? [...scope.elsewhere].filter((id) => atOrBelow(memberPaths.get(id) ?? [], l.path)) : [];
      const others = [...scope.apart.values()].filter((a) => below(a.path, l.path)).map(ofOthers);
      const conds = [inKind(kindOf(l.path)), ...within(l.win), ...(others.length ? [`NOT (${others.join(" OR ")})`] : []),
        ...(away.length ? [`COALESCE(${m}, '') NOT IN (${away.map(sqlQuote).join(", ")})`] : [])];
      parts.push(`(${conds.join(" AND ")})`);
    }
  }
  byWindow(cols.thing, scope.things);
  if (cols.record && scope.records.size) parts.push(`${quoteName(cols.record)} IN (${[...scope.records].map(sqlQuote).join(", ")})`);
  if (!parts.length) return "0";
  return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0];
}

// ---- 名前で絞り込む（MIKAGE の ui/pick_list.py: 幅・大文字小文字・カタカナとひらがなを見ない） ------------------------

/** 比べる形: NFKC・小文字・カタカナはひらがなに。 */
export function foldText(text: unknown): string {
  return String(text ?? "").normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** 打った言葉のすべてを、言葉のどれかに含むもの（はじめの言葉で始まるものが先、あとはもとの順）。 */
export function narrowedAt(wordsOf: string[][], typed: string): number[] {
  const words = foldText(typed).split(/\s+/).filter(Boolean);
  if (!words.length) return wordsOf.map((_w, i) => i);
  const hits = wordsOf.flatMap((ks, i) => (words.every((w) => ks.some((k) => k.includes(w))) ? [i] : []));
  const first = hits.filter((i) => wordsOf[i].some((k) => k.startsWith(words[0])));
  const taken = new Set(first);
  return [...first, ...hits.filter((i) => !taken.has(i))];
}

/** 点の言葉（名前・別名。比べる形）。 */
export const wordsOf = (...texts: unknown[]): string => texts.map(foldText).filter(Boolean).join("\n");
/** 点が打った言葉のすべてを含むか。 */
export const nodeMatches = (n: TreeNode, typed: string): boolean => narrowedAt([n.words.split("\n")], typed).length > 0;

// ---- 衛星 -------------------------------------------------------------------------------------------

/** 衛星の種別（光学・SAR・IR。設定ファイルの satelliteKinds で変えられる。MIKAGE の core/plan/kinds.py）。 */
export interface SatKind {
  name: string;
  match: RegExp | null;
}
export const BUILT_IN_KINDS: SatKind[] = [
  { name: "光学", match: null },
  { name: "SAR", match: /SAR|radar|レーダ/i },
  { name: "IR", match: /赤外|サーマル|(?<![A-Za-z])(?:T|LW|MW)?IR(?![A-Za-z])|thermal|infrared/i },
];

/** 設定ファイルの satelliteKinds → 種別（使えなければ光学・SAR・IR）。 */
export function satKindsOf(v: unknown): SatKind[] {
  if (!Array.isArray(v) || !v.length) return BUILT_IN_KINDS;
  const out: SatKind[] = [];
  for (const x of v) {
    const o = typeof x === "string" ? { name: x } : x && typeof x === "object" ? (x as Record<string, unknown>) : null;
    const name = typeof o?.name === "string" ? o.name.normalize("NFKC").trim() : "";
    if (!name || name === "任意" || out.some((k) => k.name.toLowerCase() === name.toLowerCase())) continue;
    const base = BUILT_IN_KINDS.find((k) => k.name.toLowerCase() === name.toLowerCase());
    let match = base && !("match" in o!) ? base.match : null;
    if (typeof o!.match === "string" && o!.match.trim()) {
      try {
        match = new RegExp(o!.match, "i");
      } catch {
        match = null;
      }
    }
    out.push({ name, match });
  }
  return out.length ? out : BUILT_IN_KINDS;
}

/** 衛星カタログの種別の値（SENSOR_TYPE）→ 種別の名前（同じ名前、なければ match、なければ match のない最初の種別）。 */
export function kindOfSat(text: unknown, kinds: SatKind[] = BUILT_IN_KINDS): string {
  const other = (kinds.find((k) => !k.match) ?? kinds[0]).name;
  const t = String(text ?? "").normalize("NFKC").trim();
  if (!t) return other;
  const own = kinds.find((k) => k.name.normalize("NFKC").toLowerCase() === t.toLowerCase());
  if (own) return own.name;
  return kinds.find((k) => k.match?.test(t))?.name ?? other;
}

export interface SatRow {
  name: string;
  series: string;
  /** 衛星カタログの種別の値（そのまま）。 */
  kind: string;
  system: string;
  /** 衛星に付いた機密区分の文（なしは表の区分）。 */
  said?: string;
}
export interface SatOutage {
  satellite: string;
  system: string;
  reason: string;
  /** 撮像停止（でなければ制限あり）。 */
  stop: boolean;
  /** 発生日時・復旧見込み・復旧日時（ミリ秒。なしは null）。 */
  start: number | null;
  expected: number | null;
  recovered: number | null;
}
export interface SatelliteMaster {
  sats: SatRow[];
  /** 衛星名 → 別名（衛星名の対応表。1 行に複数はカンマ区切り）。kind: その別名の画像の種別（書いたまま。"" は衛星の種別）。 */
  aliases: { name: string; alias: string; kind?: string }[];
  outages: SatOutage[];
  kinds: SatKind[];
}

/** 名前（比べる形）→ 衛星カタログの衛星名（衛星名・別名から）。 */
export function satIndex(m: SatelliteMaster): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of m.sats) if (s.name && !out.has(nameKey(s.name))) out.set(nameKey(s.name), s.name);
  const known = new Set(m.sats.map((s) => s.name));
  for (const a of m.aliases) {
    // 対応表の衛星名が衛星カタログにない（別のカタログの綴り）ときは、それを衛星名に
    const target = known.has(a.name) ? a.name : out.get(nameKey(a.name)) ?? a.name;
    if (!out.has(nameKey(a.name))) out.set(nameKey(a.name), target);
    for (const x of splitList(a.alias)) if (nameKey(x) && !out.has(nameKey(x))) out.set(nameKey(x), target);
  }
  out.delete("");
  return out;
}

/** 衛星 → 主な種別のほかの種別 → その種別の別名（比べる形）。 */
export type OtherKinds = Map<string, Map<string, Set<string>>>;

/**
 * 光学と IR の両方を積む衛星（衛星名の対応表の別名の種別が、衛星カタログの種別と違う衛星）の、ほかの種別とその別名。
 * 同じ別名に違う種別を書いたものは見ない（MIKAGE の core/plan/names.py の kind_of）。
 */
export function otherKinds(m: SatelliteMaster, index: Map<string, string> = satIndex(m)): OtherKinds {
  const said = new Map<string, Set<string>>();
  for (const a of m.aliases) {
    if (!a.kind) continue;
    for (const x of splitList(a.alias)) {
      const key = nameKey(x);
      if (!key || index.get(key) !== index.get(nameKey(a.name))) continue;
      said.set(key, (said.get(key) ?? new Set()).add(kindOfSat(a.kind, m.kinds)));
    }
  }
  const out: OtherKinds = new Map();
  for (const [key, kinds] of said) {
    const name = index.get(key)!;
    const [kind] = kinds;
    if (kinds.size !== 1 || kind === mainKind(m, name)) continue;
    const of = out.get(name) ?? new Map<string, Set<string>>();
    of.set(kind, (of.get(kind) ?? new Set()).add(key));
    out.set(name, of);
  }
  return out;
}

/** 衛星カタログの種別（主な種別）。 */
const mainKind = (m: SatelliteMaster, name: string) => kindOfSat(m.sats.find((s) => s.name === name)?.kind, m.kinds);

/**
 * シリーズ（比べる形）→ 両方を積む衛星だけがその種別にするほかの種別（KOMPSAT-3A の IR。IR だけの衛星がシリーズにあれば除く）。
 * その種別の下のシリーズは「シリーズ@IR:KOMPSAT」、ほかは「シリーズ:KOMPSAT」。
 */
function seriesKinds(m: SatelliteMaster, dual: OtherKinds): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const main = (series: string) => m.sats.filter((s) => nameKey(s.series) === series).map((s) => kindOfSat(s.kind, m.kinds));
  for (const [name, of] of dual) {
    const series = nameKey(m.sats.find((s) => s.name === name)?.series);
    if (!series) continue;
    const own = main(series);
    for (const kind of of.keys()) if (!own.includes(kind)) out.set(series, (out.get(series) ?? new Set()).add(kind));
  }
  return out;
}

/** 「衛星@IR:KOMPSAT-3A」「シリーズ@IR:KOMPSAT」→ 種別と名前（ほかは null）。 */
function ofKind(key: string): { series: boolean; kind: string; name: string } | null {
  const head = [SAT_OF_KIND_HEAD, SERIES_OF_KIND_HEAD].find((h) => key.startsWith(h));
  const at = head ? key.indexOf(":", head.length) : -1;
  return head && at >= 0 ? { series: head === SERIES_OF_KIND_HEAD, kind: key.slice(head.length, at), name: key.slice(at + 1) } : null;
}

/** 障害の状態（MIKAGE の core/plan/outages.py: 予定・発生中・見込み超過・復旧済み）。 */
export function outageStatus(o: SatOutage, now: number = Date.now()): "予定" | "発生中" | "見込み超過" | "復旧済み" {
  if (o.recovered !== null && o.recovered <= now) return "復旧済み";
  if (o.start !== null && o.start > now) return "予定";
  if (o.recovered === null && o.expected !== null && o.expected <= now) return "見込み超過";
  return "発生中";
}

/** 衛星ごとのまだ復旧していない障害（予定・発生中・見込み超過）。システムの障害はそのシステムの衛星すべてに。 */
export function activeOutages(m: SatelliteMaster, now: number = Date.now()): Map<string, SatOutage[]> {
  const out = new Map<string, SatOutage[]>();
  const index = satIndex(m);
  for (const o of m.outages) {
    if (outageStatus(o, now) === "復旧済み") continue;
    const names = o.satellite
      ? [index.get(nameKey(o.satellite)) ?? o.satellite]
      : o.system ? m.sats.filter((s) => s.system && nameKey(s.system) === nameKey(o.system)).map((s) => s.name) : [];
    for (const n of names) out.set(n, [...(out.get(n) ?? []), o]);
  }
  return out;
}

const SAT_HEAD = { kind: SAT_KIND_HEAD, series: SAT_SERIES_HEAD, sat: "衛星:", value: "値:" } as const;
/** 衛星カタログにない値をまとめた枝の鍵。 */
export const OTHER_SATS = "他:";

/** 「12/25 18:00」（MIKAGE の when_text と同じ短い形。選んだ時刻で）。 */
const whenText = (ms: number) => {
  const p = partsOf(ms);
  return `${p.month}/${p.day} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};

/** 障害の 1 行（「衛星の障害（発生中）: 姿勢制御の不具合、撮像停止、復旧見込み 12/25 18:00」）。 */
function outageLine(o: SatOutage, now: number): string {
  const status = outageStatus(o, now);
  const parts = [o.reason, o.stop ? (o.satellite ? "撮像停止" : "受付停止") : ""].filter(Boolean);
  if (status === "見込み超過") parts.push(`復旧見込み ${whenText(o.expected!)} を超過`);
  else {
    if (status === "予定" && o.start !== null) parts.push(`${whenText(o.start)} から`);
    if (o.expected !== null) parts.push(`復旧見込み ${whenText(o.expected)}`);
  }
  return `衛星の障害（${status}）${parts.length ? `: ${parts.join("、")}` : ""}`;
}

/** 障害の印（MIKAGE の衛星の一覧と同じ: 発生中・見込み超過は「障害」、予定だけなら「障害予定」）と説明。 */
function outageMark(list: SatOutage[] | undefined, now: number): Pick<TreeNode, "badge" | "tone" | "hint"> {
  if (!list?.length) return {};
  const on = list.some((o) => outageStatus(o, now) !== "予定");
  return { badge: on ? "障害" : "障害予定", tone: "warn", hint: list.map((o) => outageLine(o, now)).join("\n") };
}

interface SatelliteTreeOptions { all?: boolean; keep?: string[]; now?: number }

const satLeaf = (key: string, label: string, extra: Partial<TreeNode> = {}): TreeNode => ({ key, label, level: "衛星", children: [], count: 0, all: 0, words: wordsOf(label), ...extra });

type SatKinds = typeof BUILT_IN_KINDS;
/** 撮像依頼の「種別:光学」（衛星もシリーズも指定していない依頼）の種別（木の種別でなければ ""）。 */
const kindNamed = (kinds: SatKinds, k: string) => kinds.find((x) => nameKey(x.name) === nameKey(k))?.name ?? "";

/** 撮像依頼の値を、種別なしの形に（「光学のシリーズ」→「シリーズ:…」）。 */
function plainAsked(value: string | null): string | null {
  const asked = ofKind(value ?? "");
  return asked ? (asked.series ? SAT_HEAD.series : "") + asked.name : value;
}

/** 値を足し込む。 */
function addCount(n: TreeNode, c: ValueCount): void {
  n.count += c.count;
  n.all += c.all;
}

/** 衛星カタログがないとき: 値の一覧（撮像依頼のシリーズ・種別だけの依頼も 1 行ずつ）。 */
function satelliteList(kinds: SatKinds, counts: ValueCount[], empty: TreeNode, keepEmpty: boolean): TreeNode[] {
  const out = new Map<string, TreeNode>();
  const take = (key: string, make: () => TreeNode) => {
    const n = out.get(key) ?? make();
    out.set(key, n);
    return n;
  };
  for (const c of counts) {
    const v = plainAsked(c.value);
    const series = v?.startsWith(SAT_HEAD.series) ? v.slice(SAT_HEAD.series.length) : "";
    const kind = v?.startsWith(SAT_HEAD.kind) ? kindNamed(kinds, v.slice(SAT_HEAD.kind.length)) : "";
    let n = empty;
    if (series) n = take(SAT_HEAD.series + series, () => satLeaf(SAT_HEAD.series + series, series, { level: "衛星シリーズ" }));
    else if (kind) n = take(SAT_HEAD.kind + kind, () => satLeaf(SAT_HEAD.kind + kind, kind, { level: "種別" }));
    else if (v !== null && v !== "" && !v.startsWith(SAT_HEAD.kind)) n = take(v, () => satLeaf(SAT_HEAD.value + v, v));
    addCount(n, c);
  }
  const list = [...out.values()].sort(byLabel);
  return empty.all || keepEmpty ? [...list, empty] : list;
}

/** 衛星カタログから木を組み立てる（点は、はじめて要るときに作る）。 */
class SatelliteTree {
  private readonly index: Map<string, string>;
  private readonly dual: OtherKinds;
  private readonly apart: Map<string, Set<string>>;
  private readonly outages: Map<string, SatOutage[]>;
  readonly sats = new Map<string, SatRow>();
  private readonly nodes = new Map<string, TreeNode>();
  private readonly kindNodes = new Map<string, TreeNode>();
  readonly others: TreeNode = { key: OTHER_SATS, label: "（衛星カタログにない）", level: "", children: [], count: 0, all: 0, words: "" };

  constructor(private readonly master: SatelliteMaster, private readonly kinds: SatKinds, private readonly empty: TreeNode, private readonly now: number) {
    this.index = satIndex(master);
    this.dual = otherKinds(master, this.index);
    this.apart = seriesKinds(master, this.dual);
    this.outages = activeOutages(master, now);
    for (const s of master.sats) if (s.name && !this.sats.has(s.name)) this.sats.set(s.name, s);
  }

  /** 名前（比べる形）の、主な種別のほかの種別（主な種別は ""）。 */
  private kindIn(name: string, key: string): string {
    return [...(this.dual.get(name) ?? [])].find(([, keys]) => keys.has(key))?.[0] ?? "";
  }

  private kindNode(name: string): TreeNode {
    let n = this.kindNodes.get(name);
    if (!n) {
      n = { key: SAT_HEAD.kind + name, label: name, level: "種別", children: [], count: 0, all: 0, words: wordsOf(name) };
      this.kindNodes.set(name, n);
    }
    return n;
  }

  /** シリーズの枝（種別の点 k の下。なければ作る）。 */
  private seriesUnder(k: TreeNode, series: string): TreeNode {
    const sk = `${k.label}\u0000${series}`;
    let g = this.nodes.get(sk);
    if (!g) {
      g = { key: this.apart.get(nameKey(series))?.has(k.label) ? `${SERIES_OF_KIND_HEAD}${k.label}:${series}` : SAT_HEAD.series + series, label: series, level: "衛星シリーズ", children: [], count: 0, all: 0, words: wordsOf(series) };
      this.nodes.set(sk, g);
      k.children.push(g);
    }
    return g;
  }

  /** 衛星の別名（両方を積む衛星は、その種別の別名だけ）。 */
  private aliasesOf(name: string, kind: string): string[] {
    const own = (x: string) => (this.dual.get(name) ? this.kindIn(name, nameKey(x)) === kind : true);
    return this.master.aliases.filter((a) => (this.index.get(nameKey(a.name)) ?? a.name) === name).flatMap((a) => [a.name, ...splitList(a.alias)]).filter((x) => x !== name && own(x));
  }

  /** 衛星の点。kind: 主な種別のほかの種別の点（両方を積む衛星。"" は主な種別）。 */
  satNode(name: string, kind = ""): TreeNode {
    const key = kind ? `${SAT_OF_KIND_HEAD}${kind}:${name}` : SAT_HEAD.sat + name;
    const made = this.nodes.get(key);
    if (made) return made;
    const s = this.sats.get(name);
    const k = this.kindNode(kind || kindOfSat(s?.kind, this.kinds));
    const others = this.aliasesOf(name, kind);
    const n = satLeaf(key, name, { words: wordsOf(name, s?.series, ...others), ...outageMark(this.outages.get(name), this.now) });
    if (others.length) n.hint = [`別名: ${others.join("、")}`, n.hint].filter(Boolean).join("\n");
    this.nodes.set(key, n);
    (s?.series ? this.seriesUnder(k, s.series) : k).children.push(n);
    return n;
  }

  /** 衛星カタログの衛星をすべて（両方を積む衛星は両方の種別に）。 */
  addAll(): void {
    for (const name of this.sats.keys()) for (const kind of ["", ...(this.dual.get(name)?.keys() ?? [])]) this.satNode(name, kind);
  }

  /** カタログにない値の点。 */
  private otherNode(key: string, make: () => TreeNode): TreeNode {
    let n = this.others.children.find((x) => x.key === key);
    if (!n) this.others.children.push((n = make()));
    return n;
  }

  /**
   * シリーズの枝（そのシリーズの衛星の枝を作って。カタログにないシリーズは「（衛星カタログにない）」の下に）。kind: 依頼の種別
   * （その種別の衛星があれば、その種別の下の枝）。
   */
  private seriesNode(series: string, kind = ""): TreeNode {
    const list = this.master.sats.filter((x) => x.series && nameKey(x.series) === nameKey(series));
    const both = kind ? list.find((x) => this.dual.get(x.name)?.has(kind)) : undefined;
    const s = list.find((x) => kindOfSat(x.kind, this.kinds) === kind) ?? both ?? list[0];
    if (s) {
      const other = s === both ? kind : "";
      this.satNode(s.name, other);
      const g = this.nodes.get(`${this.kindNode(other || kindOfSat(s.kind, this.kinds)).label}\u0000${s.series}`);
      if (g) return g;
    }
    const key = SAT_HEAD.series + series;
    return this.otherNode(key, () => satLeaf(key, series, { level: "衛星シリーズ" }));
  }

  /** 衛星の名前（別名）の値の点。askedKind は撮像依頼の種別。 */
  private namedNode(text: string, askedKind: string | undefined): TreeNode {
    const name = this.index.get(nameKey(text));
    if (!name) return this.otherNode(SAT_HEAD.value + text, () => satLeaf(SAT_HEAD.value + text, text));
    const asked = askedKind === undefined ? "" : kindNamed(this.kinds, askedKind);
    return this.satNode(name, this.kindIn(name, nameKey(text)) || (this.dual.get(name)?.has(asked) ? asked : ""));
  }

  /**
   * 値の点。撮像依頼の衛星・シリーズは依頼の種別つき（satelliteCountSql）。衛星を指定していない依頼は、シリーズだけ →
   * そのシリーズ、種別だけ → その種別（任意は衛星名なし）。
   */
  nodeOf(value: string | null): TreeNode {
    if (value === null || value === "") return this.empty;
    const asked = ofKind(value);
    if (asked?.series) return this.seriesNode(asked.name, kindNamed(this.kinds, asked.kind));
    if (value.startsWith(SAT_HEAD.series)) return this.seriesNode(value.slice(SAT_HEAD.series.length));
    if (value.startsWith(SAT_HEAD.kind)) {
      const k = kindNamed(this.kinds, value.slice(SAT_HEAD.kind.length));
      return k ? this.kindNode(k) : this.empty;
    }
    return this.namedNode(asked?.name ?? value, asked?.kind);
  }

  /** 種別の点（種別の順）。シリーズ・衛星は衛星カタログの順。 */
  roots(): TreeNode[] {
    const order = [...this.sats.keys()];
    const sort = (list: TreeNode[]) => list.sort((a, b) => {
      const x = order.indexOf(a.label);
      const y = order.indexOf(b.label);
      return x >= 0 && y >= 0 ? x - y : byLabel(a, b);
    });
    const roots = this.kinds.map((k) => this.kindNodes.get(k.name)).filter((n): n is TreeNode => Boolean(n));
    for (const r of roots) {
      sort(r.children);
      for (const c of r.children) sort(c.children);
    }
    this.others.children.sort(byLabel);
    if (this.others.children.length) roots.push(this.others);
    return roots;
  }
}

/**
 * 衛星の木（種別 ▸ 衛星シリーズ ▸ 衛星）。データの値は衛星名の対応表で衛星カタログの衛星名にまとめ、カタログにない値は
 * 「（衛星カタログにない）」の下に。基礎情報がなければ値の一覧。all: 衛星カタログの衛星を件数 0 でも出す。
 * 光学と IR の両方を積む衛星（otherKinds）は両方の種別の下に出し、値は別名の種別で、撮像依頼は依頼の種別で分ける。
 */
export function satelliteTree(master: SatelliteMaster | null, counts: ValueCount[], opts: SatelliteTreeOptions = {}): TreeNode[] {
  const empty = satLeaf(EMPTY_KEY, "（衛星名なし）", { level: "" });
  const keep = opts.keep ?? [];
  const kinds = master?.kinds.length ? master.kinds : BUILT_IN_KINDS;
  if (!master || !master.sats.length) return satelliteList(kinds, counts, empty, keep.includes(EMPTY_KEY));
  const tree = new SatelliteTree(master, kinds, empty, opts.now ?? Date.now());
  if (opts.all) tree.addAll();
  for (const v of counts) addCount(tree.nodeOf(v.value), v);
  const roots = tree.roots();
  if (empty.all || keep.includes(EMPTY_KEY)) roots.push(empty);
  for (const r of roots) sumUp(r);
  return opts.all ? roots : prune(roots, new Set(keep));
}

/** 選んだ種別ごとの名前（比べる形・衛星の名前 → 選んだ種別。"" は主な種別）。 */
type PickedKinds = Map<string, Set<string>>;
const addPicked = (to: PickedKinds, name: string, kind: string) => to.set(name, (to.get(name) ?? new Set()).add(kind));

const quoted = (names: Iterable<string>) => [...names].map(sqlQuote).join(", ");
const after = (k: string, head: string) => (k.startsWith(head) ? k.slice(head.length) : "");

/** 衛星の条件を、選んだ鍵から組み立てる（satelliteWhere の中身）。 */
class SatelliteCondition {
  private readonly c: string;
  /** 並びの列か（撮像依頼の SATELLITES）。 */
  private readonly list: boolean;
  /** 撮像依頼のシリーズ・種別の列（なければ ""）。 */
  private readonly series: string;
  private readonly kind: string;
  private readonly index: Map<string, string>;
  private readonly kinds: SatKinds;
  private readonly sats: SatRow[];
  private readonly dual: OtherKinds;
  private readonly apart: Map<string, Set<string>>;
  /** 当てる名前（比べる形）・カタログにない値・できた条件。 */
  private readonly want = new Set<string>();
  private readonly raw: string[] = [];
  private readonly parts: string[] = [];
  /** 選んだ衛星と、両方を積む衛星は選んだ種別。 */
  private readonly taken: PickedKinds = new Map();
  /** 撮像依頼の衛星を指定していない依頼に当てるシリーズ（比べる形。選んだ種別は衛星と同じ）・種別（比べる形）。 */
  private readonly pickedSeries: PickedKinds = new Map();
  private readonly pickedKinds = new Set<string>();

  constructor(column: string, private readonly master: SatelliteMaster | null, columns: string[]) {
    this.c = quoteName(column);
    this.list = isListColumn(column);
    const req = requestColumns(column, columns);
    this.series = req?.series ? quoteName(req.series) : "";
    this.kind = req?.kind ? quoteName(req.kind) : "";
    this.kinds = master?.kinds.length ? master.kinds : BUILT_IN_KINDS;
    this.sats = master?.sats ?? [];
    this.index = master ? satIndex(master) : new Map();
    this.dual = master ? otherKinds(master, this.index) : new Map();
    this.apart = master ? seriesKinds(master, this.dual) : new Map();
  }

  /** 並びの値のどれかが set のどれか（NOT: どれでもないものがある）。 */
  private anyOf(set: string[], not = false): string {
    return `EXISTS (SELECT 1 FROM json_each(LIST_KEYS(${this.c}, 'name')) AS "__e" WHERE "__e".value ${not ? "NOT " : ""}IN (${quoted(set)}))`;
  }

  /** （衛星名なし）。撮像依頼: 衛星もシリーズも指定せず、種別が木の種別でもない（任意）。 */
  private pickEmpty(): void {
    const { c, series, kind } = this;
    if (!this.list) { this.parts.push(`(${c} IS NULL OR ${c} = '')`); return; }
    const kindNames = quoted(this.kinds.map((x) => nameKey(x.name)));
    this.parts.push(`(${[emptySql(c), ...(series ? [emptySql(series)] : []), ...(kind ? [`(${emptySql(kind)} OR NAME_KEY(${kind}) NOT IN (${kindNames}))`] : [])].join(" AND ")})`);
  }

  /** （衛星カタログにない）: カタログの名前のどれでもない値。 */
  private pickOthers(): void {
    const { c } = this;
    const all = [...this.index.keys()];
    this.parts.push(this.list ? (all.length ? this.anyOf(all, true) : `NOT ${emptySql(c)}`)
      : `(${c} IS NOT NULL AND ${c} <> ''${all.length ? ` AND NAME_KEY(${c}) NOT IN (${quoted(all)})` : ""})`);
  }

  /** 衛星（part: 両方を積む衛星のほかの種別。"" は主な種別）と、そのシリーズ。 */
  private take(name: string, part = ""): void {
    addPicked(this.taken, name, part);
    const series = nameKey(this.sats.find((s) => s.name === name)?.series);
    if (series) addPicked(this.pickedSeries, series, this.apart.get(series)?.has(part) ? part : "");
  }

  /** 両方を積む衛星・そのシリーズのほかの種別（対応表が変わってその種別がなければ、何も当たらない）。 */
  private pickOtherKind(other: { series: boolean; name: string; kind: string }): void {
    const names = other.series ? this.sats.filter((s) => s.series === other.name).map((s) => s.name) : [other.name];
    for (const n of names) if (this.dual.get(n)?.has(other.kind)) this.take(n, other.kind);
  }

  private pickKind(name: string): void {
    for (const s of this.sats) if (kindOfSat(s.kind, this.kinds) === name) this.take(s.name);
    for (const [n, of] of this.dual) if (of.has(name)) this.take(n, name);
    this.pickedKinds.add(nameKey(name));
  }

  private pickSeries(name: string): void {
    const apart = this.apart.get(nameKey(name));
    for (const s of this.sats) if (s.series === name) {
      this.take(s.name);
      // ほかの種別の枝が別（シリーズ@IR:…）でなければ、その種別も
      for (const x of this.dual.get(s.name)?.keys() ?? []) if (!apart?.has(x)) this.take(s.name, x);
    }
    addPicked(this.pickedSeries, nameKey(name), "");
  }

  /**
   * 選んだ鍵 1 つ。撮像依頼のシリーズだけの依頼は、選んだ衛星のシリーズ（シリーズを選んだらそのシリーズ）、種別だけの依頼は
   * 種別を選んだとき。
   */
  pick(k: string): void {
    if (k === EMPTY_KEY) return this.pickEmpty();
    if (k === OTHER_SATS) return this.pickOthers();
    if (k.startsWith(SAT_HEAD.value)) { this.raw.push(k.slice(SAT_HEAD.value.length)); return undefined; }
    const other = ofKind(k);
    if (other) return this.pickOtherKind(other);
    const [kind, series] = [after(k, SAT_HEAD.kind), after(k, SAT_HEAD.series)];
    if (kind) return this.pickKind(kind);
    if (series) return this.pickSeries(series);
    if (this.master && k.startsWith(SAT_HEAD.sat)) this.take(k.slice(SAT_HEAD.sat.length));
    return undefined;
  }

  /** 撮像依頼の種別が、選んだ種別 picked（"" は of のどれでもない種別）か。of: 分けて出す種別。 */
  private kindCond(picked: Set<string>, of: Iterable<string>): string {
    const { kind } = this;
    const names = picked.has("") ? [...of].filter((x) => !picked.has(x)) : [...picked];
    const hit = `NAME_KEY(${kind}) IN (${quoted(names.map((x) => nameKey(x)))})`;
    return picked.has("") ? `(${emptySql(kind)} OR NOT ${hit})` : hit;
  }

  /** 選んだ衛星の名前と別名（両方を積む衛星の一方だけなら、その種別の別名。撮像依頼は、ほかの名前なら依頼の種別で）。 */
  private takeNames(): void {
    for (const [name, kindsOf] of this.taken) {
      const keys = [nameKey(name), ...[...this.index].filter(([, n]) => n === name).map(([key]) => key)];
      const of = this.dual.get(name);
      if (!of || ["", ...of.keys()].every((x) => kindsOf.has(x))) {
        for (const key of keys) this.want.add(key);
        continue;
      }
      const main = keys.filter((key) => key && ![...of.values()].some((ks) => ks.has(key)));
      for (const x of kindsOf) for (const key of of.get(x) ?? []) this.want.add(key);
      if (this.kind) this.parts.push(`(${this.anyOf(main)} AND ${this.kindCond(kindsOf, of.keys())})`);
      else if (kindsOf.has("")) for (const key of main) this.want.add(key);
    }
  }

  /** 撮像依頼の、衛星を指定せずシリーズを指定した依頼。 */
  private seriesParts(): void {
    const { series, kind, pickedSeries, apart } = this;
    const inSeries = (names: string[], more = "") => this.parts.push(`(${emptySql(this.c)} AND EXISTS (SELECT 1 FROM json_each(LIST_KEYS(${series}, 'name')) AS "__e" WHERE "__e".value IN (${quoted(names.sort())}))${more})`);
    /** 種別で分けて出すシリーズの一方だけを選んだか（なければシリーズだけで）。 */
    const half = (name: string, picked: Set<string>) => kind && [...(apart.get(name) ?? [])].some((x) => !picked.has(x) || !picked.has(""));
    const whole = [...pickedSeries].filter(([name, picked]) => !half(name, picked) && (kind || picked.has(""))).map(([name]) => name);
    if (whole.length) inSeries(whole);
    for (const [name, picked] of pickedSeries) if (half(name, picked)) inSeries([name], ` AND ${this.kindCond(picked, apart.get(name)!)}`);
  }

  private listParts(): void {
    const { c, series, kind, want, pickedKinds } = this;
    for (const r of this.raw) want.add(nameKey(r));
    want.delete("");
    if (want.size) this.parts.push(this.anyOf([...want].sort()));
    if (series) this.seriesParts();
    if (kind && pickedKinds.size) this.parts.push(`(${emptySql(c)}${series ? ` AND ${emptySql(series)}` : ""} AND NAME_KEY(${kind}) IN (${quoted([...pickedKinds].sort())}))`);
  }

  private plainParts(): void {
    const { c, raw, want } = this;
    if (want.size) this.parts.push(`NAME_KEY(${c}) IN (${quoted([...want].sort())})`);
    if (raw.length) this.parts.push(raw.length === 1 ? `${c} = ${sqlQuote(raw[0])}` : `${c} IN (${quoted(raw)})`);
  }

  conditions(): string[] {
    this.takeNames();
    this.want.delete("");
    this.pickedSeries.delete("");
    if (this.list) this.listParts();
    else this.plainParts();
    return this.parts;
  }
}

/**
 * 衛星で絞る SQL の条件（"" は絞らない）。種別・シリーズ・衛星は、その衛星の名前と別名のどれか（比べる形で。NAME_KEY は
 * ページの中の SQLite に足した関数）。カタログにない値はその値、（衛星カタログにない）はカタログの名前のどれでもない値。
 * 並びの列（撮像依頼の SATELLITES「ASNARO-2,StriX-α」）は、どれか 1 つが合えば。撮像依頼は MIKAGE の依頼と同じ見方で、
 * 衛星を指定せずシリーズを指定した依頼はそのシリーズの衛星を選んだとき、種別だけの依頼は種別を選んだときだけ当たる。
 * columns: データの列（撮像依頼のシリーズ・種別の列を見る）。光学と IR の両方を積む衛星（otherKinds）は、種別を選んだときと
 * どちらかの種別の衛星・シリーズを選んだとき、その種別の別名の値だけ（撮像依頼は、依頼の種別がその種別のものも）。
 */
export function satelliteWhere(column: string, keys: string[], master: SatelliteMaster | null, columns: string[] = []): string {
  if (!column) return "";
  const made = new SatelliteCondition(column, master, columns);
  for (const k of new Set(keys)) made.pick(k);
  const parts = made.conditions();
  // 選んだ衛星・シリーズ・種別に当たる衛星がない（カタログが変わった）: 何も当たらない
  if (!parts.length) return keys.length ? "0" : "";
  return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0];
}

/** 上の欄の言葉（鍵の名前の部分。光学と IR の両方を積む衛星は「KOMPSAT-3A（IR）」）。 */
export function satelliteText(key: string, master: SatelliteMaster | null = null): string {
  if (key === EMPTY_KEY) return "（衛星名なし）";
  if (key === OTHER_SATS) return "（衛星カタログにない）";
  const other = ofKind(key);
  if (other) return `${other.name}（${other.kind}）`;
  const name = key.slice(key.indexOf(":") + 1);
  if (master && key.startsWith(SAT_HEAD.sat) && otherKinds(master).has(name)) return `${name}（${mainKind(master, name)}）`;
  for (const h of Object.values(SAT_HEAD)) if (key.startsWith(h)) return key.slice(h.length);
  return key;
}

// ---- 列の見当 --------------------------------------------------------------------------------------------

/** 分類・個体・衛星の列のよくある名前（MIKAGE の表の既定の属性名と、テンプレート・ビューの名前）。 */
export const COLUMN_NAMES = {
  taxonomy: ["KIND", "種別", "分類", "CLASS_PATH", "KIND_PATH"],
  member: ["MEMBER_ID", "個体ID"],
  memberName: ["OBJECT_NAME", "名前", "個体名", "MEMBER_NAME", "モノの名前"],
  satellite: ["SAT_NAME", "SATELLITE", "SATELLITES", "SENSOR", "SENSOR_NAME", "衛星", "衛星名", "センサー"],
  /** 組織の紐付けを見る対象物・記録の列。 */
  thing: ["OBJECT_ID", "対象物ID", "モノID"],
  record: ["OBS_ID", "記録ID"],
  /** 地域の列（管理番号・地名の OBJECTID・地名・形状）。 */
  areaId: ["NAMED_AREA_ID", "AREA_ID", "管理番号", "地名の管理番号"],
  areaOid: ["NAMED_AREA_OBJECTID"],
  areaName: ["PLACE_NAME", "地名", "AREA_NAME", "NAMED_AREA_NAME", "PLACE"],
  shape: ["SHAPE", "形状"],
  /** チームの列・人の列。 */
  team: ["REQUEST_GROUP", "TEAM_NAME", "OWNER_GROUP", "PRIMARY_TEAM", "GROUP_NAME", "チーム", "依頼グループ"],
  person: ["OBSERVER", "RECORDED_BY", "CREATED_USER", "OWNER_USER", "REVIEWER", "USER_NAME", "UPDATED_USER", "記録者", "作成者", "利用者名"],
  /** イベントの紐付けを見る列（項目の種類ごと）。 */
  image: ["IMAGE_ID", "IMG_ID", "画像ID"],
  request: ["REQUEST_ID", "依頼ID"],
  building: ["BUILDING_ID", "建物ID"],
  /** 組織の列（組織 ID）。 */
  org: ["ORG_ID", "ORGANIZATION_ID", "組織ID"],
} as const;

/** 列の見当（names の順に、大文字・小文字を問わず最初に当たる列。なければ ""）。 */
export function guessColumn(columns: string[], names: readonly string[]): string {
  for (const n of names) {
    const hit = columns.find((c) => c.toUpperCase() === n.toUpperCase());
    if (hit) return hit;
  }
  return "";
}

/** 地域・チーム・人・イベントの決め方（列の見当つき）。time はデータの期間の列。 */
function placeSelector(mode: SelectorMode, columns: string[], keep: Partial<SelectorSpec>, time: string): SelectorSpec {
  const base = { ...newSelector(), mode, style: "checks" as const, multiple: true, initial: null };
  const g = (names: readonly string[]) => guessColumn(columns, names);
  const kept = keep.column && columns.includes(keep.column) ? keep.column : "";
  if (mode === "area") {
    const tries: [string, string][] = [["id", g(COLUMN_NAMES.areaId)], ["oid", g(COLUMN_NAMES.areaOid)], ["name", g(COLUMN_NAMES.areaName)], ["shape", g(COLUMN_NAMES.shape)]];
    const [by, column] = tries.find(([, c]) => c) ?? ["id", kept];
    return { ...base, column, by, group: "parent" };
  }
  if (mode === "team") {
    const team = g(COLUMN_NAMES.team);
    const person = g(COLUMN_NAMES.person);
    return { ...base, column: team || person || kept, by: team || !person ? "team" : "person" };
  }
  // イベント: 紐付けの列があれば紐付けで、なければ期間と範囲で
  const items: [string, string][] = [["observation", g(COLUMN_NAMES.record)], ["image", g(COLUMN_NAMES.image)], ["request", g(COLUMN_NAMES.request)], ["building", g(COLUMN_NAMES.building)]];
  const [item, link] = items.find(([, c]) => c) ?? ["observation", ""];
  const shape = g(COLUMN_NAMES.shape);
  const t = time && columns.includes(time) ? time : "";
  const by = link ? "link" : "period";
  return { ...base, column: link || t || kept, by, item, ...(t ? { time: t } : {}), ...(shape ? { shape } : {}) };
}

/** 分類のツリー・衛星（地域・チーム・人・イベントも）の決め方（列の見当つき）。データを絞るだけ。time はデータの期間の列。 */
export function treeSelector(mode: SelectorMode, columns: string[], keep: Partial<SelectorSpec> = {}, time = ""): SelectorSpec {
  if (mode === "area" || mode === "team" || mode === "event") return placeSelector(mode, columns, keep, time);
  if (mode === "org") {
    // 組織の列があればその値で、なければ組織の持つもの（分類の列と個体の列）で
    const org = guessColumn(columns, COLUMN_NAMES.org);
    const kind = org ? "" : guessColumn(columns, COLUMN_NAMES.taxonomy);
    const member = kind ? guessColumn(columns, COLUMN_NAMES.member) : "";
    const kept = keep.column && columns.includes(keep.column) ? keep.column : "";
    return {
      ...newSelector(), mode, column: org || kind || kept, style: "checks", multiple: true, initial: null, by: org || !kind ? "org" : "holding",
      ...(member ? { member } : {}),
    };
  }
  const tax = mode === "taxonomy";
  const column = guessColumn(columns, tax ? COLUMN_NAMES.taxonomy : COLUMN_NAMES.satellite) || (keep.column && columns.includes(keep.column) ? keep.column : "");
  const member = tax ? guessColumn(columns, COLUMN_NAMES.member) : "";
  const memberName = member ? guessColumn(columns, COLUMN_NAMES.memberName) : "";
  return {
    ...newSelector(), mode, column, style: "checks", multiple: true, initial: null,
    ...(member ? { member } : {}), ...(memberName ? { memberName } : {}), ...(tax ? { look: "tree" as const } : {}),
  };
}
