// MIKAGE の条件のパネル: 分類のツリー（大分類 ▸ 分類 ▸ … ▸ 個体）と衛星（種別 ▸ 衛星シリーズ ▸ 衛星）。
// 既定は木（チェックで複数。上を選ぶと下もすべて、名前を押すと「それだけ」）。分類は段ごとのボタン（1 つ。観測記録ドックの
// フォームと同じ）でも。分類はどちらも上に「組織」の行（観測記録ドックと同じ: 組織とその下の組織のものに絞る）。
// 名前・別名での絞り込みは MIKAGE の一覧（ui/pick_list.py）と同じ: 幅・大文字小文字・カタカナとひらがなを見ない。
// 上の欄に置くと、押して開く。
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon, XIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Note, Problem } from "@/components/app";
import type { Panel, SelValue } from "./model";
import {
  type OrgScope, type TreeNode, type ValueCount, MEMBER_HEAD, ORG_HEAD, foldText, levelCaptions, narrowedAt, nodeMatches, orgFind, orgScope, orgTree, orgsWithClasses,
  pathOf, satelliteTree, scopeIsEmpty, taxonomyTree,
} from "./trees";
import { selectorLabel } from "./selector";
import { dayText } from "../core/zone";
import { type AreaBy, type AreaGroup, type EventBy, type TeamBy, LIST_HEAD, areaTree, eventTree, splitHead, teamTree } from "./places";
import { type OrgBy, orgTreeOf } from "./org-select";
import * as masters from "./masters";
import type * as st from "./state";

const num = (v: SqlValue | undefined): number => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : Number(v ?? 0) || 0);
const txt = (v: SqlValue | undefined): string | null => (v === null || v === undefined ? null : String(v));

/** 段のボタンがこれより多い段は、名前で絞り込める一覧（MIKAGE の KIND_CHIPS_MAX）。 */
const CHIPS_MAX = 16;
/** 個体のボタンの数（残りは「ほか n ▾」の一覧。MIKAGE の MEMBER_CHIPS_MAX）。 */
const MEMBER_CHIPS_MAX = 24;

/** 答えの行 → 値ごとの件数（all は絞る前の答えから）。 */
export function valueCounts(r: st.PanelResult | undefined): ValueCount[] {
  const now = r?.answer;
  const base = r?.base ?? now;
  if (!base) return [];
  const at = (a: { columns: string[] }, c: string) => a.columns.indexOf(c);
  const opt = (row: SqlValue[], a: { columns: string[] }, c: string) => (at(a, c) >= 0 ? txt(row[at(a, c)]) : null);
  const key = (row: SqlValue[], a: { columns: string[] }) => JSON.stringify([txt(row[at(a, "値")]), opt(row, a, "個体"), opt(row, a, "日"), opt(row, a, "形")]);
  const out = new Map<string, ValueCount>();
  for (const row of base.rows) {
    const k = key(row, base);
    const v = out.get(k) ?? {
      value: txt(row[at(base, "値")]), member: opt(row, base, "個体"), name: opt(row, base, "名前"), count: 0, all: 0,
      ...(at(base, "日") >= 0 ? { day: opt(row, base, "日"), shape: opt(row, base, "形") } : {}),
    };
    v.all += num(row[at(base, "件数")]);
    out.set(k, v);
  }
  if (now) {
    // 絞ったあとの件数（絞る前と同じ答えなら同じ）
    if (now === base) for (const v of out.values()) v.count = v.all;
    else for (const row of now.rows) {
      const v = out.get(key(row, now));
      if (v) v.count += num(row[at(now, "件数")]);
    }
  }
  return [...out.values()];
}

/** 選んだ組織の持つもの（組織台帳を読んでいなければ null）。 */
function useScope(org: string): OrgScope | null {
  const book = masters.orgs.value;
  const tax = masters.taxonomy.value;
  return useMemo(() => (org && book ? orgScope(book, org, tax) : null), [org, book, tax]);
}

/** パネルの木（基礎情報とデータの値から）。 */
export function useTree(p: Panel, r: st.PanelResult | undefined, chosen: string[], scope: OrgScope | null = null, list = ""): TreeNode[] {
  const s = p.selector!;
  const tax = masters.taxonomy.value;
  const sats = masters.satellites.value;
  const areas = masters.areas.value;
  const teams = masters.teams.value;
  const events = masters.events.value;
  const orgBook = masters.orgs.value;
  return useMemo(() => {
    const counts = valueCounts(r);
    const keep = chosen;
    switch (s.mode) {
      case "taxonomy": return taxonomyTree(tax, counts, { all: s.all, keep, scope });
      case "area": return areaTree(areas, counts, { by: (s.by ?? "id") as AreaBy, group: (s.group ?? "parent") as AreaGroup, all: s.all, keep, list });
      case "team": return teamTree(teams, counts, { by: (s.by ?? "team") as TeamBy, all: s.all, keep });
      case "event": return eventTree(events, counts, { by: (s.by ?? "link") as EventBy, item: s.item, all: s.all, keep, dayOf: dayText });
      case "org": return orgTreeOf(orgBook, tax, counts, { by: (s.by ?? "org") as OrgBy, all: s.all, keep });
      default: return satelliteTree(sats, counts, { all: s.all, keep });
    }
  }, [r, s.mode, s.all, s.by, s.group, s.item, tax, sats, areas, teams, events, orgBook, chosen.join("\u0000"), scope, list]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** 木の鍵 → 上の鍵（親）。 */
function parents(nodes: TreeNode[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const walk = (list: TreeNode[], up: string | null) => { for (const n of list) { out.set(n.key, up); walk(n.children, n.key); } };
  walk(nodes, null);
  return out;
}

const countText = (n: TreeNode) => (n.count === n.all ? n.count.toLocaleString("ja-JP") : `${n.count.toLocaleString("ja-JP")}/${n.all.toLocaleString("ja-JP")}`);
const COUNT_TIP = "件数（他の条件で絞り込んだもの / すべて）";
const isMemberKey = (key: string) => key.startsWith(MEMBER_HEAD);
const isMember = (n: TreeNode) => isMemberKey(n.key);

/** 見出しの横の状態（読み込み中・基礎情報なし）。 */
function MasterNote({ p }: { p: Panel }) {
  const kind = p.selector!.mode as masters.MasterKind;
  const i = masters.info.value[kind];
  const name = masters.MASTER_LABEL[kind] ?? "基礎情報";
  if (!i) return null;
  if (i.state === "running") return <Note>{name}の読み込み中…</Note>;
  if (i.state === "error") return <Note className="text-destructive" title={i.error}>{name}の読み込みに失敗（データの値で表示）</Note>;
  return null;
}

/** 木の上の検索欄の言葉（MIKAGE の一覧と同じ）。 */
const PLACEHOLDER: Record<string, string> = {
  taxonomy: "名前・別名で絞り込み", satellite: "衛星名・別名・シリーズで絞り込み", area: "名前・よみがな・別名・管理番号で絞り込み",
  team: "チーム名・ユーザー名・記録者名で絞り込み", event: "イベント名・種別・メモで絞り込み", org: "組織名・よみがな・別名・組織 ID で絞り込み",
};

export function TreeSelectorBody({ p, r, v, set, docked = "" }: { p: Panel; r?: st.PanelResult; v: SelValue | null; set: (v: SelValue | null) => void; docked?: "" | "top" | "side" }) {
  const s = p.selector!;
  const raw = (v?.list ?? []).filter((x): x is string => typeof x === "string");
  // 上の行の鍵（分類は組織、地域は管理番号リスト）
  const HEAD = s.mode === "taxonomy" ? ORG_HEAD : s.mode === "area" ? LIST_HEAD : "";
  const { head: up, keys } = HEAD ? splitHead(raw, HEAD) : { head: "", keys: raw };
  const org = s.mode === "taxonomy" ? up : "";
  const scope = useScope(org);
  const nodes = useTree(p, r, keys, scope, s.mode === "area" ? up : "");
  if (r?.state === "error" && !r.answer) return <Problem className="m-auto">{r.error}</Problem>;
  /** 木の鍵を入れる（組織・リストはそのまま）。 */
  const setKeys = (next: string[]) => {
    const list = [...(up ? [HEAD + up] : []), ...next];
    set(list.length ? { list } : null);
  };
  const setUp = (id: string) => {
    const list = [...(id ? [HEAD + id] : []), ...keys];
    set(list.length ? { list } : null);
  };
  const head = s.mode === "taxonomy" ? <OrgRow org={org} scope={scope} set={setUp} /> : s.mode === "area" ? <ListRow list={up} set={setUp} /> : null;
  const headLabel = s.mode === "area" ? "リスト:" : "組織:";
  const label = p.title || (MIKAGE_TITLES[s.mode] ?? s.column);
  const body = s.mode === "taxonomy" && s.look === "levels"
    ? (
      <>
        <LevelButtons nodes={nodes} chosen={keys[0] ?? ""} set={(k) => setKeys(k ? [k] : [])} head={head} scoped={Boolean(scope)} />
        {/* 木で複数を選んだまま段ごとのボタンに変えた: ボタンに出るのは 1 つなので、残りを言う */}
        {keys.length > 1 ? <Note>ほか {keys.slice(1).map((k) => (isMemberKey(k) ? "個体" : pathOf(k).at(-1))).join("・")} も選択中（ボタンを押すと 1 つのみ選択）</Note> : null}
      </>
    )
    : <Tree nodes={nodes} chosen={keys} set={setKeys} label={label} head={head} headLabel={headLabel} placeholder={PLACEHOLDER[s.mode] ?? PLACEHOLDER.taxonomy}
      empty={s.mode === "event" ? "該当するイベントなし（すべて表示するには「データにないイベントも表示」をチェック）" : "値なし"} />;
  if (docked === "top") {
    const text = selectorLabel(s, v, masters.context(), p.title).replace(/^.*? = /, "") || "すべて";
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="outline" size="xs" className="treePick max-w-64 justify-between" aria-label={p.title || s.column}>
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">{text}</span><ChevronDownIcon />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="flex max-h-[28rem] w-96 flex-col gap-1.5 p-2">
          <MasterNote p={p} />
          {body}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      <MasterNote p={p} />
      {body}
    </div>
  );
}

// ---- 名前で絞り込める一覧（MIKAGE の ui/pick_list.py） ----------------------------------------------------------

export interface PickItem {
  text: string;
  value: string;
  /** ほかに探せる言葉（別名・よみがな）。 */
  keys?: string[];
  /** 後ろの薄い字（個体の分類など）。 */
  note?: string;
  tip?: string;
  /** 字下げ（組織の木）。 */
  depth?: number;
}

/** 上に入力欄、下に一覧。打った言葉のすべてを含むものに絞り、はじめの言葉で始まるものが先。↑↓・Page Up/Down・Enter・Esc。 */
function PickList({ items, chosen, placeholder, pick }: { items: PickItem[]; chosen: string; placeholder: string; pick: (value: string) => void }) {
  const [typed, setTyped] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const words = useMemo(() => items.map((i) => [i.text, ...(i.keys ?? []), i.note ?? ""].map(foldText).filter(Boolean)), [items]);
  const shown = useMemo(() => narrowedAt(words, typed).map((i) => items[i]), [words, items, typed]);
  const move = (to: number) => {
    const next = Math.max(0, Math.min(shown.length - 1, to));
    setAt(next);
    list.current?.querySelectorAll("[role=option]")[next]?.scrollIntoView({ block: "nearest" });
  };
  const keyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return; // 変換の確定の Enter では選ばない
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[e.key];
    if (step) {
      e.preventDefault();
      move(at + step);
    } else if (e.key === "Enter" && shown[at]) {
      e.preventDefault();
      pick(shown[at].value);
    }
  };
  return (
    <div className="pickList flex min-h-0 flex-col gap-1">
      <Input autoFocus className="h-7 text-xs" value={typed} placeholder={placeholder} aria-label={placeholder} onKeyDown={keyDown}
        onChange={(e) => { setTyped(e.target.value); setAt(0); }} />
      <div ref={list} role="listbox" aria-label={placeholder} className="max-h-72 min-h-0 overflow-auto">
        {shown.map((i, k) => (
          <button key={i.value} type="button" role="option" aria-selected={k === at} title={i.tip}
            className={cn("flex w-full items-baseline gap-2 rounded px-1.5 py-0.5 text-left text-xs", k === at && "bg-accent", i.value === chosen && "font-semibold")}
            style={{ paddingLeft: `${(typed ? 0 : i.depth ?? 0) * 12 + 6}px` }} onMouseMove={() => k !== at && setAt(k)} onClick={() => pick(i.value)}>
            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{i.text}</span>
            {i.note ? <span className="shrink-0 text-[10px] text-muted-foreground">{i.note}</span> : null}
          </button>
        ))}
      </div>
      <Note className="text-right">{shown.length.toLocaleString("ja-JP")} / {items.length.toLocaleString("ja-JP")} 件</Note>
    </div>
  );
}

/** 押すと名前で絞り込める一覧を開くボタン（段の選択・組織・「ほか n ▾」）。 */
function PickButton({ label, items, chosen, placeholder, pick, pressed = false, className, tip }: {
  label: ReactNode; items: PickItem[]; chosen: string; placeholder: string; pick: (value: string) => void; pressed?: boolean; className?: string; tip?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant={pressed ? "default" : "outline"} size="xs" className={cn("max-w-full justify-between", className)} aria-pressed={pressed} title={tip}>
          {label}<ChevronDownIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <PickList items={items} chosen={chosen} placeholder={placeholder} pick={(x) => { setOpen(false); pick(x); }} />
      </PopoverContent>
    </Popover>
  );
}

// ---- 組織（観測記録ドックの「組織」と同じ） -----------------------------------------------------------------------

/** 「組織 [すべて ▾] ×」: 選ぶと、その組織（とその下の組織）の分類・個体に絞る。組織台帳と紐付けの表があるときだけ。 */
function OrgRow({ org, scope, set }: { org: string; scope: OrgScope | null; set: (id: string) => void }) {
  const book = masters.orgs.value;
  const tax = masters.taxonomy.value;
  const items = useMemo((): PickItem[] => {
    if (!book) return [];
    const wanted = orgsWithClasses(book, tax);
    return orgTree(book, (o) => wanted.has(o.id.toLowerCase())).map(({ org: o, depth }) => ({
      text: o.name + (o.active ? "" : "（廃止）"), value: o.id, keys: [o.kana, ...o.aliases], depth,
      tip: [o.aliases.length ? `別名: ${o.aliases.join("、")}` : "", o.kana].filter(Boolean).join("\n") || undefined,
    }));
  }, [book, tax]);
  if (!book || (!items.length && !org)) return null;
  const name = org ? orgFind(book, org)?.name ?? org : "すべて";
  return (
    <>
      <PickButton label={<span className="overflow-hidden text-ellipsis whitespace-nowrap">{name}</span>} chosen={org} placeholder="組織を名前・よみがな・別名で絞り込み"
        items={[{ text: "すべて", value: "" }, ...items]} pick={set} className="orgPick min-w-28"
        tip={"分類と個体を、この組織（とその下の組織）のものに絞り込み\n個体・対象物・分類の組織の紐付けから判定（記録の日時が紐付けの期間内のもの）"} />
      {org ? <Button variant="ghost" size="icon-xs" aria-label="組織での絞り込みを解除" title="組織での絞り込みを解除" onClick={() => set("")}><XIcon /></Button> : null}
      {scope && scopeIsEmpty(scope) ? <Note title="この組織（とその下）に紐付いた個体・対象物・分類なし">紐付けなし</Note> : null}
    </>
  );
}

// ---- 管理番号リスト（MIKAGE の「管理番号リスト」: 全員・自分のチーム・自分のもの） -------------------------------------

/** 「リスト [すべて ▾] ×」: 選ぶと、そのリストの地域だけにする。管理番号リストの表があるときだけ。 */
function ListRow({ list, set }: { list: string; set: (id: string) => void }) {
  const book = masters.areas.value;
  const items = useMemo((): PickItem[] => (book?.lists ?? []).map((l) => ({
    text: l.name, value: l.id, note: `${l.items.length.toLocaleString("ja-JP")} 件`, keys: [l.share, l.team].filter(Boolean),
    tip: [l.share ? `公開 ${l.share}${l.team ? `（${l.team}）` : ""}` : "", l.owner ? `作成者 ${l.owner}` : ""].filter(Boolean).join("\n") || undefined,
  })), [book]);
  if (!book || (!items.length && !list)) return null;
  const name = list ? book.lists.find((l) => l.id === list)?.name ?? list : "すべて";
  return (
    <>
      <PickButton label={<span className="overflow-hidden text-ellipsis whitespace-nowrap">{name}</span>} chosen={list} placeholder="リストを名前で絞り込み"
        items={[{ text: "すべて", value: "" }, ...items]} pick={set} className="listPick min-w-28" tip="地域を、この管理番号リストの地域に絞り込み" />
      {list ? <Button variant="ghost" size="icon-xs" aria-label="リストでの絞り込みを解除" title="リストでの絞り込みを解除" onClick={() => set("")}><XIcon /></Button> : null}
    </>
  );
}

/** 部品の既定の題。 */
const MIKAGE_TITLES: Record<string, string> = { taxonomy: "分類", satellite: "衛星", area: "地域", team: "チーム・人", event: "イベント", org: "組織" };

// ---- 木 ---------------------------------------------------------------------------------------------------

export function Tree({ nodes, chosen, set, label, head, headLabel = "組織:", placeholder, empty = "値なし", bare = false }: {
  nodes: TreeNode[]; chosen: string[]; set: (keys: string[]) => void; label: string; head?: ReactNode; headLabel?: string; placeholder: string; empty?: string;
  /** 件数を出さない（データの値でなく、名前だけの木）。 */
  bare?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const up = useMemo(() => parents(nodes), [nodes]);
  const on = new Set(chosen);
  const size = up.size;
  /** 上の鍵のどれかを選んでいるか。 */
  const underChosen = (key: string): boolean => {
    for (let k = up.get(key) ?? null; k; k = up.get(k) ?? null) if (on.has(k)) return true;
    return false;
  };
  /** 下のどれかを選んでいるか。 */
  const someBelow = (n: TreeNode): boolean => n.children.some((c) => on.has(c.key) || someBelow(c));
  // 絞り込み: 名前・別名に当たる点と、その上（当たった点は開いて見せる）
  const shown = useMemo(() => {
    if (!query.trim()) return null;
    const keep = new Set<string>();
    const walk = (list: TreeNode[]): boolean => {
      let any = false;
      for (const n of list) {
        const below = walk(n.children);
        if (nodeMatches(n, query) || below) {
          keep.add(n.key);
          any = true;
        }
      }
      return any;
    };
    walk(nodes);
    return keep;
  }, [nodes, query]);
  const toggle = (n: TreeNode) => {
    // 下の選択は上に含める（上を選んだら下の鍵は外す）
    if (on.has(n.key)) {
      set(chosen.filter((k) => k !== n.key));
      return;
    }
    const below = new Set<string>();
    const walk = (list: TreeNode[]) => { for (const c of list) { below.add(c.key); walk(c.children); } };
    walk(n.children);
    set([...chosen.filter((k) => !below.has(k)), n.key]);
  };
  const only = (n: TreeNode) => set(chosen.length === 1 && chosen[0] === n.key ? [] : [n.key]);
  // はじめは 1 段目だけ開く（点が少なければすべて）
  const isOpen = (n: TreeNode, depth: number) => (shown ? true : open[n.key] ?? (size <= 30 || depth === 0 && nodes.length <= 3 || someBelow(n)));
  const row = (n: TreeNode, depth: number): ReactNode => {
    if (shown && !shown.has(n.key)) return null;
    const inherited = underChosen(n.key);
    const checked = on.has(n.key) || inherited ? true : someBelow(n) ? "indeterminate" : false;
    const expanded = n.children.length > 0 && isOpen(n, depth);
    return (
      <li key={n.key} role="treeitem" aria-expanded={n.children.length ? expanded : undefined} aria-selected={on.has(n.key)} data-key={n.key}>
        <div className={cn("treeRow group flex items-center gap-1 rounded py-0.5 pr-1 text-xs hover:bg-accent/50", n.count === 0 && !bare && "text-muted-foreground")} style={{ paddingLeft: `${depth * 14 + 2}px` }} title={n.hint}>
          {n.children.length ? (
            <button type="button" className="flex size-4 shrink-0 items-center justify-center text-muted-foreground" aria-label={expanded ? "閉じる" : "開く"}
              onClick={() => setOpen({ ...open, [n.key]: !expanded })}>
              {expanded ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
            </button>
          ) : <span className="size-4 shrink-0" />}
          {n.caption ? null : <Checkbox checked={checked} disabled={inherited} aria-label={n.label} title={inherited ? "上の項目を選択中（上の選択を解除すると個別に選択可能）" : undefined} onCheckedChange={() => toggle(n)} />}
          <button type="button" className={cn("min-w-0 flex-1 overflow-hidden text-left text-ellipsis whitespace-nowrap", n.caption && "font-semibold text-muted-foreground")}
            title={n.hint ?? (n.caption ? undefined : bare ? "選択（再度押すと解除）" : "この項目のみを選択（再度押すと解除）")}
            onClick={() => (n.caption ? setOpen({ ...open, [n.key]: !expanded }) : bare ? inherited || toggle(n) : only(n))}>
            {n.label}
            {n.level ? <span className="ml-1.5 text-[10px] text-muted-foreground">{n.level}</span> : null}
          </button>
          {n.badge ? <Badge variant="outline" className="h-4 border-orange-600 px-1 text-[10px] text-orange-700 dark:text-orange-400">{n.badge}</Badge> : null}
          {bare ? null : <span className="shrink-0 text-muted-foreground tabular-nums" title={n.count === n.all ? "件数" : COUNT_TIP}>{countText(n)}</span>}
        </div>
        {expanded ? <ul role="group">{n.children.map((c) => row(c, depth + 1))}</ul> : null}
      </li>
    );
  };
  return (
    <>
      {head ? <div className="flex items-center gap-1.5"><span className="text-xs text-muted-foreground">{headLabel}</span>{head}</div> : null}
      {size > 8 || query ? (
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="h-7 pl-7 text-xs" value={query} placeholder={placeholder} aria-label={placeholder} onChange={(e) => setQuery(e.target.value)} />
          {query ? <Button variant="ghost" size="icon-xs" className="absolute top-0.5 right-0.5" aria-label="絞り込みの文字をクリア" onClick={() => setQuery("")}><XIcon /></Button> : null}
        </div>
      ) : null}
      {chosen.length ? <Button variant="ghost" size="xs" className="self-start" onClick={() => set([])}>すべて解除</Button> : null}
      <ul className="tree min-h-0 flex-1 overflow-auto" role="tree" aria-label={label} aria-multiselectable>
        {nodes.map((n) => row(n, 0))}
      </ul>
      {!nodes.length ? <Note>{empty}</Note> : shown && !shown.size ? <Note>「{query}」に該当する名前なし</Note> : null}
    </>
  );
}

// ---- 段ごとのボタン（分類。観測記録ドックのフォームの種別と同じ） --------------------------------------------------

/** 段の見出しの幅（分類体系の出しうる見出しすべてのいちばん広いもの。段が変わってもボタンが動かない）。 */
function CaptionRoom() {
  const tax = masters.taxonomy.value;
  const captions = useMemo(() => ["組織", ...levelCaptions(tax)], [tax]);
  return (
    <div aria-hidden className="invisible h-0 overflow-hidden text-xs">
      {captions.map((c) => <div key={c}>{c}:</div>)}
    </div>
  );
}

/**
 * 1 段目に大分類、選ぶと次の段に下の分類、分類を選ぶと個体（艦名・機番）の段。押した段まで選ぶ。押してある
 * ボタンをもう一度押すと、その段から下の選択を外す。16 より多い段は名前で絞り込める一覧、個体は 24 まで（残りは
 * 「ほか n ▾」の一覧）。組織で絞っているときの個体は、選んだ分類の下のその組織の個体すべて。
 */
function LevelButtons({ nodes, chosen, set, head, scoped }: { nodes: TreeNode[]; chosen: string; set: (key: string) => void; head: ReactNode; scoped: boolean }) {
  const up = useMemo(() => parents(nodes), [nodes]);
  const byKey = useMemo(() => {
    const out = new Map<string, TreeNode>();
    const walk = (list: TreeNode[]) => { for (const n of list) { out.set(n.key, n); walk(n.children); } };
    walk(nodes);
    return out;
  }, [nodes]);
  // 選んだ点までの道（根から。個体なら、その分類まで）
  const path: string[] = [];
  for (let k: string | null = chosen && up.has(chosen) ? chosen : null; k; k = up.get(k) ?? null) path.unshift(k);
  const member = path.length && isMember(byKey.get(path[path.length - 1])!) ? path.pop()! : "";
  const rows: { level: string; list: TreeNode[]; at: string; up: string }[] = [];
  let list = nodes.filter((n) => !isMember(n));
  for (let d = 0; list.length; d++) {
    rows.push({ level: list[0].level || (d === 0 ? "大分類" : `第 ${d + 1} 階層`), list, at: path[d] ?? "", up: path[d - 1] ?? "" });
    const next = list.find((n) => n.key === path[d]);
    if (!next) break;
    list = next.children.filter((n) => !isMember(n));
  }
  // 個体の段: 選んだ分類の個体（組織で絞っていれば、その下のすべて）
  const kind = path.length ? byKey.get(path[path.length - 1]) : undefined;
  const members: { n: TreeNode; at: string }[] = [];
  if (kind) {
    const walk = (n: TreeNode, deep: boolean) => {
      for (const c of n.children) {
        if (isMember(c)) members.push({ n: c, at: n.key });
        else if (deep) walk(c, deep);
      }
    };
    walk(kind, scoped);
  }
  const chip = (n: TreeNode, pressed: boolean, run: () => void, tip: string) => (
    <Button key={n.key} variant={pressed ? "default" : "outline"} size="xs" aria-pressed={pressed} title={[tip, n.hint, n.count === n.all ? "" : COUNT_TIP].filter(Boolean).join("\n")}
      className={cn("levelChip", n.count === 0 && !pressed && "text-muted-foreground")} onClick={run}>
      {n.label}<span className="ml-1 tabular-nums opacity-70">{countText(n)}</span>
      {n.badge ? <span className="ml-1 text-[10px] text-orange-700">{n.badge}</span> : null}
    </Button>
  );
  const kindText = (key: string) => pathOf(key).join(" > ");
  const lines: { caption: string; body: ReactNode }[] = [];
  if (head) lines.push({ caption: "組織", body: <div className="flex flex-wrap items-center gap-1">{head}</div> });
  rows.forEach((row) => {
    const name = row.level;
    if (row.list.length > CHIPS_MAX) {
      const at = row.at ? byKey.get(row.at) : undefined;
      lines.push({
        caption: name,
        body: (
          <PickButton label={<span className="overflow-hidden text-ellipsis whitespace-nowrap">{at ? at.label : "（指定なし）"}</span>} pressed={Boolean(at)} chosen={row.at}
            placeholder={`${name}を名前で絞り込み`} tip={`${name}の選択`} className="min-w-28"
            items={[{ text: "（指定なし）", value: "" }, ...row.list.map((n) => ({ text: n.label, value: n.key, keys: n.words.split("\n"), note: countText(n), tip: n.hint }))]}
            pick={(k) => set(k || row.up)} />
        ),
      });
      return;
    }
    lines.push({
      caption: name,
      body: (
        <div className="flex flex-wrap gap-1" role="group" aria-label={name}>
          {row.list.map((n) => chip(n, row.at === n.key, () => set(row.at === n.key ? row.up : n.key), row.at === n.key ? `${name}の選択の解除` : `${kindText(n.key)} を選択`))}
        </div>
      ),
    });
  });
  if (kind && members.length) {
    const label = members[0].n.level || "個体";
    const rest = members.slice(MEMBER_CHIPS_MAX);
    const inRest = rest.some((m) => m.n.key === member);
    lines.push({
      caption: label,
      body: (
        <div className="flex flex-wrap gap-1" role="group" aria-label={label}>
          {members.slice(0, MEMBER_CHIPS_MAX).map(({ n, at }) => chip(n, member === n.key, () => set(member === n.key ? kind.key : n.key), `${n.label} を選択${at !== kind.key ? `（${kindText(at)}）` : ""}`))}
          {rest.length ? (
            <PickButton label={`ほか ${rest.length}`} pressed={inRest} chosen={member} placeholder={`${label}・別名で絞り込み`} className="memberMore"
              tip={`${label}（全 ${members.length} 件）を一覧から選択。名前・別名で絞り込み可能${inRest ? `\n選択中: ${byKey.get(member)?.label}` : ""}`}
              items={members.map(({ n, at }) => {
                const others = n.words.split("\n").slice(1);
                return { text: n.label + (n.hint?.startsWith("別名: ") ? `（${n.hint.slice(4)}）` : ""), value: n.key, keys: [n.label, ...others], note: at !== kind.key ? pathOf(at).at(-1) : "", tip: n.hint };
              })}
              pick={(k) => set(k)} />
          ) : null}
        </div>
      ),
    });
  }
  return (
    <div className="levels grid min-h-0 flex-1 auto-rows-max grid-cols-[max-content_1fr] content-start items-start gap-x-2 overflow-auto text-xs">
      <CaptionRoom />
      <div />
      {lines.map((l, i) => (
        <LevelLine key={`${i}:${l.caption}`} first={i === 0} caption={l.caption}>{l.body}</LevelLine>
      ))}
      {!nodes.length ? <Note className="col-span-2">値なし</Note> : null}
      {chosen && !up.has(chosen) ? <Note className="col-span-2">選択中: {chosen.startsWith(MEMBER_HEAD) ? "個体" : pathOf(chosen).join(" ▸ ")}（現在のデータになし）</Note> : null}
    </div>
  );
}

/** 段の 1 行（見出しは右寄せ。2 行目からは上に細い線: 折り返してもどこまでどの段かわかる）。 */
function LevelLine({ first, caption, children }: { first: boolean; caption: string; children: ReactNode }) {
  return (
    <>
      {first ? null : <div className="col-span-2 my-1 h-px bg-border" />}
      <div className="levelCaption pt-1 text-right text-muted-foreground">{caption}:</div>
      <div className="min-w-0">{children}</div>
    </>
  );
}
