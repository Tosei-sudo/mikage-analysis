// 画面「チケット」の状態: プロジェクトと選択肢（home）、チケットの一覧（list。変わった分だけ読み足す）、絞り込み、詳細、保存。
// 読んだものは、このページのメモリの中だけ（ブラウザに残すのは、画面の好み: 選んだ画面・プロジェクトの ID・並べ替え）。
import { batch, computed, signal } from "@preact/signals-react";
import { hooks } from "../core/hooks";
import { returned } from "../core/link";
import { status } from "../core/esri";
import { store } from "../core/util";
import { currentView, tabCount } from "../ui/views";
import * as api from "./api";
import type { Conflict, Found, Home, Notice, Option, Person, Project, Row, Saved, StateClass, TicketSet, Whole } from "./api";
import type { Pasted } from "./from-text/draft";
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

/** 画面・プロジェクト・設定のタブを変える前に確かめる（false なら変えない）。 */
export const leaving = { ask: async (): Promise<boolean> => true };
/** 確かめを重ねる（保存していない変更があれば聞く）。答えで元に戻す。 */
export function guard(f: () => Promise<boolean>): () => void {
  const before = leaving.ask;
  const mine = async () => (await f()) && before();
  leaving.ask = mine;
  return () => { if (leaving.ask === mine) leaving.ask = before; };
}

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
    people: new Map((h?.people ?? []).map((p) => [p.user.toUpperCase(), p])),
  };
});
export const projectOf = (id: string): Project | undefined => index.value.projects.get(id);
export const optionOf = (id: string): Option | undefined => index.value.options.get(id);
export const planOf = (id: string): api.Plan | undefined => index.value.plans.get(id);
/** 人の名前（利用者の表になければユーザー名）。 */
export const nameOf = (user: string): string => index.value.people.get(user.toUpperCase())?.name || user;
/** 利用者の表のとおりのユーザー名（大文字・小文字の違いをそろえる）。 */
export const userOf = (user: string): string => index.value.people.get(user.toUpperCase())?.user ?? user;
/** @ で知らせるときの名前（ユーザー名と名前）→ ユーザー名。 */
export const callNames = computed<[string, string][]>(() => people.value.flatMap((p): [string, string][] => [[p.user, p.user], [p.name, p.user]]));
export const people = computed<Person[]>(() => home.value?.people ?? []);
export const me = (): string => userOf(home.value?.user ?? "");
export const eye = computed<m.Eye>(() => ({ user: me(), now: now.value }));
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

/** 終了したプロジェクトを除いたチケット（すべてのプロジェクトを見るとき）。 */
export const live = computed<Row[]>(() => rows.value.filter((r) => !projectOf(r.project)?.archived));
/** 絞り込み・検索をする前の、選んだプロジェクトのチケット。 */
export const inProject = computed<Row[]>(() => (project.value ? rows.value.filter((r) => r.project === project.value) : live.value));

/** 窓口の検索（内容・コメント）の答え。q は聞いた言葉。 */
export const found = signal<{ q: string; hits: ReadonlyMap<string, api.Hit>; extra: Row[] }>({ q: "", hits: new Map(), extra: [] });
export const finding = signal(false);

/** 検索しているときに、状態の条件を選び直したか（選び直したら、そのとおりに絞る）。 */
const stateAsked = signal(false);
/** 検索しているあいだは、状態の条件が標準の「未完了」だけなら、完了も探す。 */
export const doneToo = computed(() => Boolean(query.value.trim()) && !stateAsked.value && m.sameFilter(filter.value, m.OPEN_ONLY));
/** 一覧で効いている条件（条件の札にも、これを出す）。 */
export const filterNow = computed<m.Filter>(() => (doneToo.value ? {} : filter.value));

function select(f: m.Filter, p = project.value): Row[] {
  const words = m.wordsOf(query.value);
  const e = eye.value;
  const hit = found.value.q === query.value.trim() ? found.value : null;
  const own = p === project.value ? inProject.value : live.value;
  const base = words.length && hit ? [...own, ...hit.extra.filter((r) => (p ? r.project === p : !projectOf(r.project)?.archived) && !rowMap.value.has(r.id))] : own;
  return base.filter((r) => m.passes(r, f, e) && (m.matches(r, words) || Boolean(hit?.hits.has(r.id))));
}
/** 絞り込んで並べたチケット（一覧・CSV）。 */
export const shown = computed<Row[]>(() => m.sortRows(select(filterNow.value), sort.value, names));
/** かんばんで、状態では絞らないか（状態の条件が「未完了」だけのとき。完了の列にも出すため）。 */
export const boardAll = computed(() => { const s = filter.value.state; return !s?.length || (s.length === 1 && s[0] === "@open"); });
const boardFilter = computed<m.Filter>(() => {
  const { state: _state, ...rest } = filter.value;
  return boardAll.value ? rest : filter.value;
});
/** かんばんに出すチケット。 */
export const onBoard = computed<Row[]>(() => select(boardFilter.value));
/** 検索に当てはまる、ほかのプロジェクトのチケットの数（今の画面と同じ条件で）。 */
export const elsewhere = computed(() => (project.value && query.value.trim() ? select(screen.value === "board" ? boardFilter.value : filterNow.value, "").filter((r) => r.project !== project.value).length : 0));

// ---- 確かめる窓 ------------------------------------------------------------------------------------------------

export const asking = signal<{ title: string; text: string; go: string; bad: boolean; answer: (v: boolean) => void } | null>(null);
/** 確かめる（go のボタンで true）。前の確かめが出ているときは、前のほうは「キャンセル」にする（答えを待ったまま残さない）。 */
export function sure(title: string, text: string, go: string, bad = false): Promise<boolean> {
  asking.peek()?.answer(false);
  return new Promise<boolean>((done) => {
    asking.value = { title, text, go, bad, answer: (v) => { asking.value = null; done(v); } };
  });
}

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
      // ここからは画面を使える: 通知を待つ間に開いたチケットは、アドレスに書いてよい
      seenHash = location.hash;
      await readNotices();
      readHash();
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

const CALM = 60_000;
/** 選択肢・計画・設定・人の読み直し。 */
const HOME = 10 * 60_000;
let watching = false;
/** 画面が出ている間の読み足し（1 分ごと・前に出たとき・つなぎ直したとき）。 */
export function watch(): void {
  if (watching) return;
  watching = true;
  let homeAt = Date.now();
  const here = () => currentView.peek() === "tickets" && !document.hidden;
  const look = () => {
    now.value = Date.now();
    if (!here()) return;
    void refresh();
    if (Date.now() - homeAt >= HOME) {
      homeAt = Date.now();
      void reloadHome().catch(() => {});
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
  if (!q.trim()) stateAsked.value = false;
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
    stateAsked.value = false;
    filter.value = m.cleanFilter(v.filter);
    if (v.sort && v.sort.key in m.SORT_WORD) sort.value = v.sort;
    setQuery(typeof v.q === "string" ? v.q : "");
  });
  void show(v.view === "board" ? "board" : "list", p);
}
/** 絞り込みの項目を変える。 */
export function setFilter(field: string, values: string[]): void {
  const next = { ...filterNow.peek(), [field]: values };
  if (!values.length) delete next[field];
  batch(() => {
    if (field === "state") stateAsked.value = Boolean(query.peek().trim());
    filter.value = next;
  });
}
/** 条件を標準（未完了）に戻す。検索しているときは、完了も探す。 */
export function resetFilter(): void {
  batch(() => {
    stateAsked.value = false;
    filter.value = m.OPEN_ONLY;
  });
}

// ---- 詳細 -----------------------------------------------------------------------------------------------------

/** 詳細に出しているチケットの ID（"" はなし）。 */
export const opened = signal("");
export const whole = signal<Whole | null>(null);
export const wholeError = signal("");
let wholeTurn = 0;

/** チケットを開く（ID か番号）。 */
export async function openTicket(id: string): Promise<void> {
  // 詳細の欄は「設定」にはない: 一覧へ（書きかけの設定があれば、先に聞く）
  if (screen.peek() === "settings") {
    await show("list");
    if (screen.peek() !== "list") return;
  }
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
    // 通知は、ウォッチしていないチケットにも届く（新しいチケット・自動化の「知らせる」）
    const told = notices.peek().some((n) => n.ticket === row.id && n.unread);
    const unread = row.unread || told;
    batch(() => {
      whole.value = w;
      opened.value = w.ticket.id;
      wholeError.value = "";
      // 一覧にない（前に完了した）チケットは、一覧には足さない
      if (rowMap.peek().has(row.id)) putRows([row]);
    });
    writeHash();
    if (unread) void markRead(w.ticket.id, told);
  } catch (e) {
    if (mine === wholeTurn) wholeError.value = said(e);
  }
}

/** 既読にする。できなくても、チケットは読めている（未読のまま残り、次に開いたときにもう一度）。 */
async function markRead(ticket: string, told: boolean): Promise<void> {
  try {
    await call("read", { ticket, ...(told ? { told } : {}) });
    await readNotices();
  } catch {
    // 通信断など
  }
}

// ---- 保存 -----------------------------------------------------------------------------------------------------

/** 同じ項目を、ほかの人が別の値にしていた（どちらを残すかを選ぶ窓）。 */
export const clash = signal<{ ticket: Row; list: Conflict[]; answer: (mine: boolean) => void } | null>(null);
let clashes: Promise<unknown> = Promise.resolve();
/** 選んでもらう。2 件のチケットが同時にぶつかったら、1 件ずつ順に出す。 */
function choose(ticket: Row, list: Conflict[]): Promise<boolean> {
  const mine = clashes.then(() => new Promise<boolean>((done) => {
    clash.value = { ticket, list, answer: (v) => { clash.value = null; done(v); } };
  }));
  clashes = mine;
  return mine;
}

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

/** ids のチケットの、終わっていないサブチケット（ids に入っているものは除く: いっしょに変えるので）。 */
export function openChildren(ids: string[]): Row[] {
  const own = new Set(ids);
  const w = whole.peek();
  const list = [...rowMap.peek().values(), ...(w && own.has(w.ticket.id) ? w.children.filter((x) => !rowMap.peek().has(x.id)) : [])];
  return list.filter((r) => own.has(r.parent) && !own.has(r.id) && r.stateClass !== "DONE");
}
const becomesDone = (set: TicketSet): boolean => Boolean(set.state) && optionOf(set.state!)?.stateClass === "DONE";

/** 保存の前に確かめること（なければ null）: サブチケットが残っている完了・過去の日付の期限。どちらも、そのまま保存できる。 */
function careful(before: Row | undefined, set: TicketSet): [title: string, text: string, go: string] | null {
  if (!before || before.stateClass === "DONE") return null;
  const left = becomesDone(set) ? openChildren([before.id]) : [];
  if (left.length) {
    const some = left.slice(0, 3).map((r) => r.no).join("・");
    return ["未完了のサブチケットあり", `${before.no} のサブチケット ${left.length} 件が未完了（${some}${left.length > 3 ? " など" : ""}）。このまま完了にする`, "完了にする"];
  }
  if (set.due && set.due !== before.due && set.due < Date.now()) return ["期限が過去の日付", `${before.no} の期限が ${m.pastDay(set.due, Date.now())}。このまま保存する`, "保存"];
  return null;
}
let cares: Promise<unknown> = Promise.resolve();

/**
 * チケットを直す。通れば新しい行、断られたら理由を出して null（一覧は元に戻す）。サブチケットが残っている完了と、過去の日付の
 * 期限は、保存の前に確かめる（やめたら null）。確かめが重なったら 1 つずつ順に出す。
 */
export function saveTicket(id: string, set: TicketSet, note = ""): Promise<Row | null> {
  const ask = careful(rowMap.peek().get(id) ?? whole.peek()?.ticket, set);
  if (!ask) return sendTicket(id, set, note);
  const said = cares.then(() => sure(...ask));
  cares = said;
  return said.then((ok) => (ok ? sendTicket(id, set, note) : null));
}
function sendTicket(id: string, set: TicketSet, note: string): Promise<Row | null> {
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
          // 完了で、親や待っていたチケットが自動化で動いたかもしれない
          if (v.ticket.stateClass === "DONE" && before?.stateClass !== "DONE") void refresh();
          return v.ticket;
        }
        if (!(await choose(v.ticket, v.conflict))) {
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

/** pasted: 「文章から仮入力」に貼った文章と、その仮入力（from-text/）。again: 「続けて作成」（作ったら、次の窓を開く）。 */
export interface Draft { newId: string; project: string; set: TicketSet; template: string; files: File[]; pasted?: Pasted; again?: boolean }
/** 登録の窓（null は閉じている）。 */
export const creating = signal<Draft | null>(null);
/** 書きかけで閉じた登録の窓（次に「新規チケット」を押したら、その続き。ページを閉じるまで）。 */
let kept: Draft | null = null;
/** 今の登録の窓が、書きかけの続きか。 */
export const resumed = signal(false);
/** チケットを作れるプロジェクト。 */
export const makeable = computed<Project[]>(() => projects.value.filter((p) => p.can.create));

const filled = (d: Draft): boolean => Boolean(d.set.title?.trim() || d.set.body?.trim() || d.pasted?.text.trim() || d.files.length);

/** 登録の窓を開く（初期値つき。project がなければ選んでいるもの、なければ前に作った所か 1 つ目）。 */
export function newTicket(start: { project?: string; set?: TicketSet; template?: string; again?: boolean } = {}): void {
  const can = makeable.peek();
  if (kept && !start.project && !start.set && !start.template) {
    resumed.value = true;
    creating.value = kept;
    return;
  }
  const p = [start.project, project.peek(), lastMade].find((id) => id && can.some((x) => x.id === id)) ?? can[0]?.id ?? "";
  resumed.value = false;
  creating.value = { newId: api.newId("ticket"), project: p, set: start.set ?? {}, template: start.template ?? "", files: [], ...(start.again ? { again: true } : {}) };
}
/** 登録の窓を閉じる（書きかけは残す。clear なら捨てる）。 */
export function closeNew(clear = false): void {
  const d = creating.peek();
  kept = !clear && d && filled(d) ? d : null;
  creating.value = null;
}
let lastMade = "";
/** 登録する。断られた理由は投げる。 */
export async function createTicket(d: Draft): Promise<Row> {
  const v = await call<{ ticket: Row }>("save", { newId: d.newId, project: d.project, set: d.set, ...(d.template ? { template: d.template } : {}) });
  put(v.ticket);
  lastMade = d.project;
  // テンプレートのサブチケットも一覧に
  if (d.template) void refresh();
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
/** 最後に読んだ・書いたアドレス。 */
let seenHash = "";
function writeHash(): void {
  if (currentView.peek() !== "tickets") return;
  // アドレスが変わったばかりで、まだ readHash が読んでいない（前のチケットの答えが先に届いた）: 上書きすると、開くはずのものが開かない
  if (location.hash.startsWith("#tickets/") && location.hash !== seenHash) return;
  const next = hashNow();
  if (location.hash !== next) history.replaceState(null, "", next);
  seenHash = next;
}
/** アドレスの 1 区切り。「%」の並びが壊れていれば、そのまま（開くものがないだけで、画面は止めない）。 */
function part(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
export function readHash(): void {
  seenHash = location.hash;
  const parts = location.hash.split("/").slice(1).map(part);
  if (!location.hash.startsWith("#tickets") || !parts.length || !home.peek()) return;
  if (/^TKT-\d+$|^TK-\w+$/.test(parts[0])) {
    if (whole.peek()?.ticket.no !== parts[0] && opened.peek() !== parts[0]) void openTicket(parts[0]);
    return;
  }
  const s = [...SCREENS.map(([k]) => k), "notices" as Screen].find((k) => k === parts.at(-1));
  const p = home.peek()!.projects.find((x) => x.id === parts[0])?.id;
  if (s === undefined && p === undefined) return;
  // 詳細のないアドレスに変わった: 出ている詳細は閉じる（出したままだと、アドレスが詳細のものに戻る）。
  // 読んでいる途中のチケットは、まだアドレスに入っていないだけなので閉じない
  if (whole.peek()) closeTicket();
  void show(s ?? "list", p ?? project.peek());
}
hooks.tickets = { home, rows, project, screen, filter, whole, opened, refresh, openTicket, closeTicket, saveTicket };
