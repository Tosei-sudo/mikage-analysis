// タブ「チケット」の状態: プロジェクトと選択肢（home）、チケットの一覧（list。変わった分だけ読み足す）、絞り込み、詳細、保存。
// 読んだものは、このページのメモリの中だけ（ブラウザに残すのは、画面の好み: 選んだ画面・プロジェクトの ID・並べ替え）。
import { batch, computed, signal } from "@preact/signals-react";
import { hooks } from "../core/hooks";
import { returned } from "../core/link";
import { status } from "../core/esri.js";
import { store } from "../core/util.js";
import { currentView, tabCount } from "../ui/views";
import * as api from "./api";
import type { Conflict, Found, Home, Notice, Option, Person, Project, Row, Saved, StateClass, TicketSet, Whole } from "./api";
import * as m from "./model";

export const call = api.call;

// ---- 画面 --------------------------------------------------------------------------------------------------

export type Screen = "list" | "board" | "plan" | "roadmap" | "report" | "settings" | "notices";
export const SCREENS: [Screen, string][] = [["list", "一覧"], ["board", "かんばん"], ["plan", "計画"], ["roadmap", "ロードマップ"], ["report", "レポート"], ["settings", "設定"]];

const STORE = "mikage.analysis.tickets";
interface Prefs { screen: Screen; project: string; sort: m.Sort; split: m.Split }
function readPrefs(): Prefs {
  const base: Prefs = { screen: "list", project: "", sort: m.DEFAULT_SORT, split: "" };
  try {
    const v = JSON.parse(store.get(STORE) || "null") as Partial<Prefs> | null;
    if (!v || typeof v !== "object") return base;
    return {
      screen: SCREENS.some(([s]) => s === v.screen) ? v.screen! : base.screen,
      project: typeof v.project === "string" && /^[\w-]{0,40}$/.test(v.project) ? v.project : "",
      sort: v.sort && v.sort.key in m.SORT_WORD ? { key: v.sort.key, desc: v.sort.desc === true } : base.sort,
      split: m.SPLIT_WORD.some(([k]) => k === v.split) ? v.split! : "",
    };
  } catch {
    return base;
  }
}
const first = readPrefs();
export const screen = signal<Screen>(first.screen);
/** 選んだプロジェクトの ID（"" はすべて）。 */
export const project = signal(first.project);
export const sort = signal<m.Sort>(first.sort);
/** かんばんの段の分け方。 */
export const split = signal<m.Split>(first.split);
export const filter = signal<m.Filter>(m.OPEN_ONLY);
export const query = signal("");
/** 一覧で印を付けたチケット（まとめて編集）。 */
export const picked = signal<ReadonlySet<string>>(new Set());

export function keepPrefs(): void {
  const v: Prefs = { screen: screen.peek() === "notices" ? "list" : screen.peek(), project: project.peek(), sort: sort.peek(), split: split.peek() };
  store.set(STORE, JSON.stringify(v));
}

/** 設定の画面で保存していない変更があるか（あれば、離れる前に確かめる。project/ の画面が入れる）。 */
export const leaving = { ask: async (): Promise<boolean> => true };

export async function show(next: Screen, p: string = project.peek()): Promise<void> {
  if ((next !== screen.peek() || p !== project.peek()) && !(await leaving.ask())) return;
  batch(() => {
    if (p !== project.peek()) picked.value = new Set();
    screen.value = next;
    project.value = p;
  });
  keepPrefs();
  writeHash();
}

// ---- 読んだもの ----------------------------------------------------------------------------------------------

export const home = signal<Home | null>(null);
/** 開いて読めなかった理由。 */
export const problem = signal("");
export const loading = signal(false);
const rowMap = signal<ReadonlyMap<string, Row>>(new Map());
/** 見られるチケット（未完了のすべてと、最近 90 日に動いた完了）。 */
export const rows = computed<Row[]>(() => [...rowMap.value.values()]);
export const rowOf = (id: string): Row | undefined => rowMap.value.get(id);
/** 多すぎて、新しいものだけになっている。 */
export const cut = signal(false);
let readAt = 0;

export const notices = signal<Notice[]>([]);
export const noticesUnread = signal(0);
let noticesAt = 0;

/** 今の時刻（残り時間・期限切れの見せ方。1 分ごと）。 */
export const now = signal(Date.now());

const index = computed(() => {
  const h = home.value;
  return {
    projects: new Map((h?.projects ?? []).map((p) => [p.id, p])),
    options: new Map((h?.options ?? []).map((o) => [o.id, o])),
    plans: new Map((h?.plans ?? []).map((p) => [p.id, p])),
    people: new Map((h?.people ?? []).map((p) => [p.user, p.name])),
  };
});
export const projectOf = (id: string): Project | undefined => index.value.projects.get(id);
export const optionOf = (id: string): Option | undefined => index.value.options.get(id);
export const planOf = (id: string): api.Plan | undefined => index.value.plans.get(id);
/** 人の名前（利用者の表になければユーザー名）。 */
export const nameOf = (user: string): string => index.value.people.get(user) || user;
export const isPerson = (user: string): boolean => index.value.people.has(user);
export const people = computed<Person[]>(() => home.value?.people ?? []);
export const me = (): string => home.value?.user ?? "";
export const eye = computed<m.Eye>(() => ({ user: home.value?.user ?? "", now: now.value }));
export const names: m.Names = { state: optionOf, person: nameOf, project: (id) => projectOf(id)?.name ?? "" };
/** 使っているプロジェクト（並びの順）。 */
export const projects = computed<Project[]>(() => (home.value?.projects ?? []).filter((p) => !p.archived).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "ja")));
export const flowOf = (p: string) => home.value?.settings.find((s) => s.project === p && s.type === "FLOW" && s.active);

/** 今の状態から進める状態（詳細を開いていれば、窓口の答えを優先）。 */
export function movesFor(r: Row): Option[] {
  const w = whole.value;
  const ids = w && w.ticket.id === r.id && w.ticket.state === r.state ? w.moves : m.movesOf(r.state, m.optionsOf(home.value, r.project, "STATE"), flowOf(r.project));
  return ids.map(optionOf).filter((o): o is Option => Boolean(o && o.id !== r.state));
}
export const mayWork = (r: Row): boolean => m.canWork(r, projectOf(r.project), me());

/** 絞り込み・検索をする前の、選んだプロジェクトのチケット。 */
export const inProject = computed<Row[]>(() => (project.value ? rows.value.filter((r) => r.project === project.value) : rows.value));

/** 窓口の検索（内容・コメント）の答え。q は聞いた言葉。 */
export const found = signal<{ q: string; hits: ReadonlyMap<string, api.Hit>; extra: Row[] }>({ q: "", hits: new Map(), extra: [] });
export const finding = signal(false);

/** 絞り込んで並べたチケット（一覧・かんばん・CSV）。検索しているときは完了も含めて探す（状態の条件が「未完了」だけのとき）。 */
export const shown = computed<Row[]>(() => {
  const words = m.wordsOf(query.value);
  const f = filter.value;
  const e = eye.value;
  const hit = found.value.q === query.value.trim() ? found.value : null;
  const p = project.value;
  const base = words.length && hit ? [...inProject.value, ...hit.extra.filter((r) => (!p || r.project === p) && !rowMap.value.has(r.id))] : inProject.value;
  const use = words.length && m.sameFilter(f, m.OPEN_ONLY) ? {} : f;
  return m.sortRows(base.filter((r) => m.passes(r, use, e) && (m.matches(r, words) || Boolean(hit?.hits.has(r.id)))), sort.value, names);
});

// ---- 読み取り ------------------------------------------------------------------------------------------------

interface ListAnswer { rows: Row[]; gone: string[]; at: number; cut: boolean }

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 答えの Row を一覧に反映。 */
export function putRows(list: Row[]): void {
  const open = opened.peek();
  // 開いているチケットは読んだことになっている（読み足しが先に始まっていても、未読に戻さない）
  rowMap.value = m.mergeRows(rowMap.peek(), list.map((r) => (r.id === open && r.unread ? { ...r, unread: false } : r)));
}
function patchRow(id: string, part: Partial<Row>): void {
  const r = rowMap.peek().get(id);
  if (r) rowMap.value = new Map(rowMap.peek()).set(id, { ...r, ...part });
}

export async function reloadHome(): Promise<void> {
  home.value = await call<Home>("home");
}

let opening: Promise<void> | null = null;
/** はじめて出したとき・つなぎ直したとき: すべて読む。 */
export function open(): Promise<void> {
  opening ??= (async () => {
    loading.value = true;
    try {
      const [h, list] = await Promise.all([call<Home>("home"), call<ListAnswer>("list")]);
      batch(() => {
        home.value = h;
        rowMap.value = new Map(list.rows.map((r) => [r.id, r]));
        cut.value = list.cut;
        problem.value = "";
        now.value = Date.now();
        if (project.peek() && !h.projects.some((p) => p.id === project.peek())) project.value = "";
      });
      readAt = list.at;
      await readNotices();
      readHash();
      void tick();
    } catch (e) {
      problem.value = said(e);
    } finally {
      loading.value = false;
      opening = null;
    }
  })();
  return opening;
}

async function readNotices(): Promise<void> {
  const v = await call<{ items: Notice[]; unread: number; at: number }>("notices");
  batch(() => {
    notices.value = v.items;
    noticesUnread.value = v.unread;
    tabCount.value = { ...tabCount.peek(), tickets: v.unread };
  });
  noticesAt = v.at;
}
/** 今出ている通知を、すべて読んだことにする。 */
export async function readAllNotices(): Promise<void> {
  try {
    await call("notices_read", { at: noticesAt });
    await readNotices();
  } catch (e) {
    status(said(e), "bad");
  }
}

let refreshing: Promise<void> | null = null;
/** 変わった分だけ読み足す（quiet: 失敗を出さない。1 分ごとと、前に出たとき）。 */
export function refresh(quiet = true): Promise<void> {
  if (!home.peek()) return open();
  refreshing ??= (async () => {
    try {
      const list = await call<ListAnswer>(api.ask("list", { since: readAt }));
      batch(() => {
        const open = opened.peek();
        rowMap.value = m.mergeRows(rowMap.peek(), list.rows.map((r) => (r.id === open && r.unread ? { ...r, unread: false } : r)), list.gone);
        now.value = Date.now();
      });
      readAt = list.at;
      await readNotices();
      // 開いているチケットが、ほかの人の手で動いた
      const w = whole.peek();
      if (w && list.rows.some((r) => r.id === w.ticket.id && (r.revision > w.ticket.revision || r.activityAt > w.ticket.activityAt))) await reloadTicket();
      if (!quiet) await reloadHome();
    } catch (e) {
      if (!quiet) status(`チケットの取得に失敗: ${said(e)}`, "bad");
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** 繰り返しのチケットと、時間で動く自動化（MIKAGE が動かす。二重に動かないように見るのも MIKAGE）。 */
async function tick(): Promise<void> {
  try {
    const v = await call<{ made: number; changed: number }>("tick", {});
    if (v.made || v.changed) await refresh();
  } catch { /* 次にまた */ }
}

const CALM = 60_000;
const TICK = 10 * 60_000;
let watching = false;
/** 画面が出ている間の読み足し（1 分ごと・前に出たとき・つなぎ直したとき）。 */
export function watch(): void {
  if (watching) return;
  watching = true;
  let ticked = Date.now();
  const here = () => currentView.peek() === "tickets" && !document.hidden;
  const look = () => {
    now.value = Date.now();
    if (!here()) return;
    void refresh();
    if (Date.now() - ticked >= TICK) {
      ticked = Date.now();
      void Promise.all([tick(), reloadHome().catch(() => {})]);
    }
  };
  setInterval(look, CALM);
  document.addEventListener("visibilitychange", look);
  // ほかの画面から戻ったとき: アドレスを合わせて、読み足す（#tickets/… で来たときは、その中身を開く）
  let first = true;
  currentView.subscribe((v) => {
    if (first || v !== "tickets") { first = false; return; }
    setTimeout(() => {
      if (location.hash === "#tickets") writeHash();
      else readHash();
      look();
    });
  });
  let back = returned.peek();
  returned.subscribe((n) => {
    if (n === back) return;
    back = n;
    void (problem.peek() || !home.peek() ? open() : refresh(false));
  });
}

let findTimer: ReturnType<typeof setTimeout> | undefined;
let findTurn = 0;
/** 検索の言葉を変える。番号・題名はその場で、内容とコメントは少し待って窓口に聞く。 */
export function setQuery(q: string): void {
  query.value = q;
  clearTimeout(findTimer);
  const text = q.trim();
  const mine = ++findTurn;
  finding.value = false;
  if (text.length < 2) return;
  findTimer = setTimeout(async () => {
    finding.value = true;
    try {
      const v = await call<Found>(api.ask("search", { q: text }));
      if (mine !== findTurn) return;
      const hits = new Map<string, api.Hit>();
      for (const h of v.hits) if (!hits.has(h.id) || h.where !== "title") hits.set(h.id, h);
      found.value = { q: text, hits, extra: v.rows };
    } catch (e) {
      if (mine === findTurn) status(`内容とコメントの検索に失敗: ${said(e)}`, "bad");
    } finally {
      if (mine === findTurn) finding.value = false;
    }
  }, 400);
}

// ---- 保存した検索 -----------------------------------------------------------------------------------------------

/** 今の検索（保存した検索の中身。project は保存した行が持つ）。 */
export const searchNow = (): object => ({ view: screen.peek() === "board" ? "board" : "list", filter: m.cleanFilter(filter.peek()), sort: sort.peek(), q: query.peek().trim() });
/** 保存した検索を出す。 */
export function applySearch(body: object, p: string = project.peek()): void {
  const v = body as { view?: string; filter?: unknown; sort?: m.Sort; q?: string };
  batch(() => {
    filter.value = m.cleanFilter(v.filter);
    if (v.sort && v.sort.key in m.SORT_WORD) sort.value = v.sort;
    setQuery(typeof v.q === "string" ? v.q : "");
  });
  void show(v.view === "board" ? "board" : "list", p);
}
/** 絞り込みの項目を変える。 */
export function setFilter(field: string, values: string[]): void {
  const next = { ...filter.peek(), [field]: values };
  if (!values.length) delete next[field];
  filter.value = next;
}

// ---- 詳細 -----------------------------------------------------------------------------------------------------

/** 詳細に出しているチケットの ID（"" はなし）。 */
export const opened = signal("");
export const whole = signal<Whole | null>(null);
export const wholeError = signal("");
let wholeTurn = 0;

/** チケットを開く（ID か番号）。 */
export async function openTicket(id: string): Promise<void> {
  const known = id.startsWith("TKT-") ? rows.peek().find((r) => r.no === id)?.id ?? id : id;
  if (whole.peek()?.ticket.id !== known) whole.value = null;
  opened.value = known;
  wholeError.value = "";
  await reloadTicket();
}
export function closeTicket(): void {
  wholeTurn++;
  batch(() => {
    opened.value = "";
    whole.value = null;
    wholeError.value = "";
  });
  writeHash();
}
/** 開いているチケットを読み直す。 */
export async function reloadTicket(): Promise<void> {
  const id = opened.peek();
  if (!id) return;
  const mine = ++wholeTurn;
  try {
    const w = await call<Whole>(api.ask("ticket", { id }));
    if (mine !== wholeTurn) return;
    const { body: _body, context: _context, ...row } = w.ticket;
    const unread = row.unread;
    batch(() => {
      whole.value = w;
      opened.value = w.ticket.id;
      wholeError.value = "";
      // 一覧にない（前に完了した）チケットは、一覧には足さない
      if (rowMap.peek().has(row.id)) putRows([row]);
    });
    writeHash();
    if (unread) {
      await call("read", { ticket: w.ticket.id });
      await readNotices();
    }
  } catch (e) {
    if (mine === wholeTurn) wholeError.value = said(e);
  }
}

// ---- 保存 -----------------------------------------------------------------------------------------------------

/** 同じ項目を、ほかの人が別の値にしていた（どちらを残すかを選ぶ窓）。 */
export const clash = signal<{ ticket: Row; list: Conflict[]; answer: (mine: boolean) => void } | null>(null);

const chains = new Map<string, Promise<unknown>>();
/** 同じチケットの保存は 1 つずつ（前の答えの revision を使う）。 */
function inTurn<T>(id: string, f: () => Promise<T>): Promise<T> {
  const run = (chains.get(id) ?? Promise.resolve()).then(f, f);
  chains.set(id, run);
  void run.finally(() => { if (chains.get(id) === run) chains.delete(id); }).catch(() => {});
  return run;
}

/** 答えを待つ間に出しておく値（一覧の列にあるものだけ）。 */
function ahead(set: TicketSet): Partial<Row> {
  const { body: _b, context: _c, errorKey: _k, custom: _u, project: _p, ...rest } = set;
  const out: Record<string, unknown> = { ...rest };
  for (const k of ["assignee", "part", "kind", "sprint", "release", "parent", "impact", "foundVersion", "fixedVersion"]) if (k in out && out[k] === null) out[k] = "";
  const c: StateClass | undefined = set.state ? optionOf(set.state)?.stateClass : undefined;
  return (c ? { ...out, stateClass: c } : out) as Partial<Row>;
}

/** チケットを直す。通れば新しい行、断られたら理由を出して null（一覧は元に戻す）。 */
export function saveTicket(id: string, set: TicketSet, note = ""): Promise<Row | null> {
  const before = rowMap.peek().get(id) ?? whole.peek()?.ticket;
  patchRow(id, ahead(set));
  return inTurn(id, async () => {
    const send = (revision: number) => call<Saved>("save", { id, revision, set, ...(note ? { note } : {}) });
    try {
      let revision = rowMap.peek().get(id)?.revision ?? (whole.peek()?.ticket.id === id ? whole.peek()!.ticket.revision : before?.revision ?? 0);
      for (;;) {
        const v = await send(revision);
        if (!v.conflict) {
          put(v.ticket);
          if (opened.peek() === id) await reloadTicket();
          return v.ticket;
        }
        const list = v.conflict;
        const mine = await new Promise<boolean>((answer) => { clash.value = { ticket: v.ticket, list, answer }; });
        clash.value = null;
        if (!mine) {
          put(v.ticket);
          if (opened.peek() === id) await reloadTicket();
          return null;
        }
        revision = v.ticket.revision;
      }
    } catch (e) {
      if (before) patchRow(id, back(before, set));
      status(`${before?.no ?? "チケット"} の保存に失敗: ${said(e)}`, "bad");
      if (opened.peek() === id) await reloadTicket();
      return null;
    }
  });
}
const put = (r: Row): void => { rowMap.value = new Map(rowMap.peek()).set(r.id, r); };
/** 直す前の値（直した項目だけ）。 */
function back(before: Row, set: TicketSet): Partial<Row> {
  const keys = Object.keys(ahead(set));
  return Object.fromEntries(keys.map((k) => [k, before[k as keyof Row]])) as Partial<Row>;
}

export async function setWatch(id: string, on: boolean): Promise<void> {
  try {
    const v = await call<{ watching: boolean }>("watch", { ticket: id, on });
    patchRow(id, { watching: v.watching });
    if (opened.peek() === id) await reloadTicket();
  } catch (e) {
    status(said(e), "bad");
  }
}

// ---- 新しいチケット ----------------------------------------------------------------------------------------------

export interface Draft { newId: string; project: string; set: TicketSet; template: string }
/** 登録の窓（null は閉じている）。 */
export const creating = signal<Draft | null>(null);
/** チケットを作れるプロジェクト。 */
export const makeable = computed<Project[]>(() => projects.value.filter((p) => p.can.create));

/** 登録の窓を開く（初期値つき。project がなければ選んでいるもの、なければ前に作った所か 1 つ目）。 */
export function newTicket(start: { project?: string; set?: TicketSet; template?: string } = {}): void {
  const can = makeable.peek();
  const p = [start.project, project.peek(), lastMade].find((id) => id && can.some((x) => x.id === id)) ?? can[0]?.id ?? "";
  creating.value = { newId: api.newId("ticket"), project: p, set: start.set ?? {}, template: start.template ?? "" };
}
let lastMade = "";
/** 登録する（通れば窓を閉じてチケットを開く）。断られた理由は投げる。 */
export async function createTicket(d: Draft): Promise<Row> {
  const v = await call<{ ticket: Row }>("save", { newId: d.newId, project: d.project, set: d.set, ...(d.template ? { template: d.template } : {}) });
  put(v.ticket);
  lastMade = d.project;
  return v.ticket;
}

// ---- アドレス ---------------------------------------------------------------------------------------------------

/** #tickets・#tickets/TKT-000128・#tickets/TP-XXXXXXXX/board（MIKAGE の通知・リンクから開く）。 */
export function hashNow(): string {
  const w = whole.peek();
  if (w) return `#tickets/${w.ticket.no}`;
  const s = screen.peek();
  const at = s === "list" ? "" : `/${s}`;
  return project.peek() ? `#tickets/${project.peek()}${at}` : `#tickets${at}`;
}
function writeHash(): void {
  if (currentView.peek() !== "tickets") return;
  const next = hashNow();
  if (location.hash !== next) history.replaceState(null, "", next);
}
export function readHash(): void {
  const parts = location.hash.split("/").slice(1).map(decodeURIComponent);
  if (!location.hash.startsWith("#tickets") || !parts.length || !home.peek()) return;
  if (/^TKT-\d+$|^TK-\w+$/.test(parts[0])) {
    if (whole.peek()?.ticket.no !== parts[0] && opened.peek() !== parts[0]) void openTicket(parts[0]);
    return;
  }
  const s = [...SCREENS.map(([k]) => k), "notices" as Screen].find((k) => k === parts.at(-1));
  const p = home.peek()!.projects.find((x) => x.id === parts[0])?.id;
  if (s || p !== undefined) void show(s ?? "list", p ?? project.peek());
}
hooks.tickets = { home, rows, project, screen, filter, whole, opened, refresh, openTicket, saveTicket };
