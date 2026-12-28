// チケットの窓口（MIKAGE の mikage/input/tickets/…）の見本: 取り決め（QGIS_SKYWATCH の docs/features/tickets.md）どおりに、メモリの中で答える。
// 画面のテストと撮影に使う。手で見るとき: npm run build のあと node tests/e2e/tickets-fake.ts（アドレスを出す）。
// 新しい頼みは more に足す（(fake, body, query) => 答え。断るときは throw new Refused("理由")）。
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Change, Comment, Conflict, Home, Link, Notice, Option, Project, Row, StateClass, TicketFile, TicketSet, Whole, Work } from "../../src/tickets/api.ts";

export class Refused extends Error {}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;
/** 日本時間のその日の終わり（23:59:59）。 */
const dayEnd = (ms: number) => Math.floor((ms + JST) / DAY) * DAY - JST + DAY - 1000;
/** 日本時間の今日の h 時 m 分。 */
const at = (now: number, days: number, h: number, mi = 0) => Math.floor((now + JST) / DAY) * DAY - JST + days * DAY + h * HOUR + mi * MIN;

export interface Whole1 {
  body: string; context: Whole["ticket"]["context"]; comments: Comment[]; changes: Change[]; links: Link[]; works: Work[];
  files: (TicketFile & { data: string })[]; watchers: string[]; same: string[]; approvals: { user: string; at: number; note: string }[];
}
type Handler = (fake: TicketsFake, body: Record<string, any>, query: URLSearchParams) => unknown;

const LABEL: Record<string, string> = {
  title: "題名", body: "内容", kind: "種類", state: "状態", priority: "優先度", impact: "影響", assignee: "担当", part: "部品", labels: "ラベル", start: "開始", due: "期限",
  foundVersion: "発生バージョン", fixedVersion: "修正バージョン", parent: "親チケット", sprint: "スプリント", release: "リリース", estimate: "見積り", project: "プロジェクト", rank: "順", level: "機密区分",
};
const WORD: Record<string, string> = { URGENT: "緊急", HIGH: "高", MIDDLE: "中", LOW: "低", STOP: "仕事が止まる", HARD: "不便", MINOR: "気になる程度" };

export class TicketsFake {
  user: string;
  home: Home;
  rows = new Map<string, Row>();
  whole = new Map<string, Whole1>();
  notices: Notice[] = [];
  /** 頼まれたもの（道と中身）。 */
  asked: { path: string; body: any }[] = [];
  more: Record<string, Handler> = {};
  /** 「文章から仮入力」の答え: 文にある語 → 言葉の手がかり（窓口 draft）と、生成 AI（mikage/ticket-draft。文字なら断る理由）。 */
  drafts: Record<string, { words: Record<string, unknown>; ai?: { kind?: string; title?: string } | string }> = {};
  /** 次の頼みを断る理由（道 → 文。1 回だけ）。 */
  refuse: Record<string, string> = {};
  private touched = new Map<string, number>();
  private gone = new Map<string, number>();
  private n = 146;
  private serial = 0;

  readonly now: () => number;

  constructor(user = "sato", now: () => number = Date.now) {
    this.user = user;
    this.now = now;
    this.home = sampleHome(user, now());
    sampleRows(this);
  }
  id(head: string): string { return `${head}${String(++this.serial).padStart(8, "0")}`; }
  option(id: string): Option | undefined { return this.home.options.find((o) => o.id === id); }
  project(id: string): Project | undefined { return this.home.projects.find((p) => p.id === id); }
  name(user: string): string { return this.home.people.find((p) => p.user === user)?.name ?? user; }
  find(id: string): Row {
    const r = this.rows.get(id) ?? [...this.rows.values()].find((x) => x.no === id);
    if (!r) throw new Refused("チケットなし（削除済みか、見られないチケット）");
    return r;
  }
  one(id: string): Whole1 {
    let w = this.whole.get(id);
    if (!w) this.whole.set(id, w = { body: "", context: null, comments: [], changes: [], links: [], works: [], files: [], watchers: [], same: [], approvals: [] });
    return w;
  }
  /** 行を直す（revision を上げ、読み足しに出す）。 */
  put(id: string, part: Partial<Row>, activity = true): Row {
    const r = { ...this.rows.get(id)!, ...part, revision: (this.rows.get(id)?.revision ?? 0) + 1, ...(activity ? { activityAt: this.now() } : {}) };
    this.rows.set(id, r);
    this.touched.set(id, ++this.serial);
    return r;
  }
  /** 画面の文にした値。 */
  word(field: string, v: unknown): string {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) return "";
    if (Array.isArray(v)) return v.join("・");
    const s = String(v);
    if (["state", "kind", "part"].includes(field)) return this.option(s)?.name ?? s;
    if (field === "assignee") return this.name(s);
    if (field === "project") return this.project(s)?.name ?? s;
    if (["sprint", "release"].includes(field)) return this.home.plans.find((p) => p.id === s)?.name ?? s;
    if (field === "parent") return this.rows.get(s)?.no ?? s;
    if (["due", "start"].includes(field)) return new Date(Number(v) + JST).toISOString().slice(0, 10);
    return WORD[s] ?? s;
  }
  change(id: string, action: Change["action"], changes: Change["changes"], note = "", actor = this.user): void {
    this.one(id).changes.push({ id: this.id("TH-"), action, actor, at: this.now(), note, changes });
  }
  /** ほかの人が直した（読み足し・ぶつかりのテスト）。 */
  other(id: string, set: TicketSet, actor: string): Row {
    return this.apply(id, set, "", actor);
  }
  apply(id: string, set: TicketSet, note = "", actor = this.user): Row {
    const before = this.rows.get(id)!;
    const w = this.one(id);
    const { body, context, custom, errorKey: _k, ...rest } = set;
    const part: Record<string, unknown> = {};
    const changes: Change["changes"] = [];
    for (const [k, v] of Object.entries(rest)) {
      const old = (before as unknown as Record<string, unknown>)[k];
      const next = v === null && typeof old === "string" ? "" : v;
      if (JSON.stringify(old) === JSON.stringify(next)) continue;
      part[k] = next;
      if (k !== "rank") changes.push({ field: k, label: LABEL[k] ?? k, from: this.word(k, old), to: this.word(k, next) });
    }
    if (body !== undefined && body !== w.body) {
      changes.push({ field: "body", label: LABEL.body, from: w.body, to: body });
      w.body = body;
    }
    if (context !== undefined) w.context = context;
    if (custom) part.custom = { ...before.custom, ...custom };
    if (set.state && set.state !== before.state) {
      const c = this.option(set.state)!.stateClass!;
      part.stateClass = c;
      part.closedAt = c === "DONE" ? before.closedAt ?? this.now() : null;
      part.pausedAt = this.option(set.state)!.pauses ? this.now() : null;
      if (c !== "TODO") part.respondedAt = before.respondedAt ?? this.now();
    }
    if (changes.length) this.change(id, "UPDATE", changes, note, actor);
    return this.put(id, part as Partial<Row>, changes.length > 0);
  }
  create(id: string, project: string, set: TicketSet, reporter = this.user): Row {
    const p = this.project(project);
    if (!p) throw new Refused("プロジェクトなし");
    if (!set.title?.trim()) throw new Refused("題名を入力");
    const pick = (type: Option["type"]) => this.home.options.filter((o) => o.project === project && o.type === type && o.active).sort((a, b) => a.order - b.order)[0]?.id ?? "";
    const state = pick("STATE");
    const at = this.now();
    this.rows.set(id, {
      id, no: `TKT-${String(++this.n).padStart(6, "0")}`, project, title: "", kind: pick("KIND"), state, stateClass: this.option(state)?.stateClass ?? "TODO", priority: "MIDDLE", impact: "",
      assignee: "", reporter, reportedAt: at, part: "", labels: [], start: null, due: null, foundVersion: "", fixedVersion: "", parent: "", sprint: "", release: "", estimate: null, spent: null,
      rank: at / 1e6, responseDue: null, respondedAt: null, resolveDue: null, closedAt: null, pausedAt: null, approval: "", errorCode: "", level: "", sameCount: 0, custom: {}, activityAt: at, revision: 0,
      unread: false, watching: true, blocked: false, blockedBy: [],
    });
    this.one(id).watchers.push(reporter);
    const r = this.apply(id, set, "", reporter);
    this.one(id).changes = [{ id: this.id("TH-"), action: "CREATE", actor: reporter, at, note: "", changes: [] }];
    return r;
  }
  can(r: Row): Whole["can"] {
    const p = this.project(r.project)!;
    const work = p.can.work || p.can.manage || r.assignee === this.user;
    return { edit: work || (r.reporter === this.user && r.stateClass !== "DONE"), work, manage: p.can.manage, approve: false, request: false };
  }

  handle(method: string, path: string, query: URLSearchParams, body: any): unknown {
    this.asked.push({ path, body });
    const why = this.refuse[path];
    if (why) {
      delete this.refuse[path];
      throw new Refused(why);
    }
    const f = this.more[path] ?? BASE[path];
    if (!f) throw new Refused(`見本にない頼み: ${method} ${path}`);
    return structuredClone(f(this, body ?? {}, query));
  }
  /** 生成 AI の代わり（mikage/ticket-draft）。 */
  model(body: any): unknown {
    this.asked.push({ path: "ticket-draft", body });
    if (body.prime) return { ready: true };
    const ai = Object.entries(this.drafts).find(([word]) => body.text.includes(word))?.[1].ai ?? {};
    if (typeof ai === "string") throw new Refused(ai);
    return { kind: body.kinds.includes(ai.kind) ? ai.kind : "", title: body.title ? ai.title ?? "" : "" };
  }
  /** since の後に変わった行。 */
  list(since: string | null): unknown {
    const at = ++this.serial;
    if (!since) return { rows: [...this.rows.values()], gone: [], at, cut: false };
    const s = Number(since);
    return { rows: [...this.touched].filter(([, t]) => t > s).map(([id]) => this.rows.get(id)).filter(Boolean), gone: [...this.gone].filter(([, t]) => t > s).map(([id]) => id), at, cut: false };
  }
  remove(id: string): void {
    this.rows.delete(id);
    this.gone.set(id, ++this.serial);
  }
}

const WROTE = { wrote: ["https://example.invalid/TBL_TICKET"] };

const BASE: Record<string, Handler> = {
  home: (f) => ({ ...f.home, now: f.now() }),
  list: (f, _b, q) => f.list(q.get("since")),
  ticket: (f, _b, q) => {
    const r = f.find(q.get("id") ?? "");
    const w = f.one(r.id);
    const states = f.home.options.filter((o) => o.project === r.project && o.type === "STATE" && o.active && o.id !== r.state).map((o) => o.id);
    const flow = f.home.settings.find((s) => s.project === r.project && s.type === "FLOW" && s.active)?.body as { moves?: Record<string, string[]> } | undefined;
    return {
      ticket: { ...r, body: w.body, context: w.context },
      comments: w.comments.map((c) => ({ ...c, mine: c.author === f.user, canDelete: c.author === f.user || f.project(r.project)!.can.manage })),
      changes: w.changes, links: w.links.map((l) => ({ ...l, ticket: l.ticket ? f.rows.get(l.ticket.id) ?? null : null })), children: [...f.rows.values()].filter((x) => x.parent === r.id),
      works: w.works.map((x) => ({ ...x, mine: x.user === f.user })), files: w.files.map(({ data: _d, ...x }) => x), watchers: w.watchers, same: w.same.includes(f.user), approvals: w.approvals,
      can: f.can(r), moves: states.filter((s) => !flow?.moves?.[r.state] || flow.moves[r.state].includes(s)),
    };
  },
  save: (f, b) => {
    const set = b.set as TicketSet;
    if (!b.id) {
      if (f.rows.has(b.newId)) return { ticket: f.rows.get(b.newId), ...WROTE };
      if (!f.project(b.project)?.can.create) throw new Refused("このプロジェクトのチケットは作成不可（作れる人以外）");
      return { ticket: f.create(b.newId, b.project, set), ...WROTE };
    }
    const r = f.find(b.id);
    const can = f.can(r);
    if (!can.work && Object.keys(set).some((k) => !["title", "body", "impact"].includes(k))) throw new Refused("状態・担当などは変更不可（進める人以外）");
    if (b.revision !== r.revision) {
      // 送った版のあとに、同じ項目が動いていたら知らせる
      const later = f.one(r.id).changes.filter((c) => c.actor !== f.user).slice(-3);
      const list: Conflict[] = later.flatMap((c) => c.changes.filter((x) => x.field in set && x.to !== f.word(x.field, (set as Record<string, unknown>)[x.field])).map((x) => ({
        field: x.field, label: x.label, mine: f.word(x.field, (set as Record<string, unknown>)[x.field]), theirs: x.to, by: c.actor, at: c.at,
      })));
      if (list.length) return { conflict: list, ticket: r };
    }
    return { ticket: f.apply(r.id, set, b.note ?? ""), ...WROTE };
  },
  comment: (f, b) => {
    const r = f.find(b.ticket);
    const mentions = [...String(b.body).matchAll(/@([\w.-]+)/g)].map((m) => m[1]).filter((u) => f.home.people.some((p) => p.user === u));
    const comment = { id: b.newId as string, author: f.user, body: b.body as string, at: f.now(), editedAt: null, mentions, files: b.files ?? [], mine: true, canDelete: true };
    f.one(r.id).comments.push(comment);
    f.put(r.id, {});
    return { comment, ...WROTE };
  },
  comment_edit: (f, b) => {
    for (const w of f.whole.values()) for (const c of w.comments) if (c.id === b.id) Object.assign(c, { body: b.body, editedAt: f.now() });
    return WROTE;
  },
  comment_delete: (f, b) => {
    for (const w of f.whole.values()) w.comments = w.comments.filter((c) => c.id !== b.id);
    return WROTE;
  },
  attach: (f, b) => {
    const w = f.one(f.find(b.ticket).id);
    const file = { id: w.files.length + 1, name: b.name, type: b.type, size: Math.floor((b.data.length * 3) / 4), data: b.data };
    w.files.push(file);
    f.change(b.ticket, "ATTACH", [], b.name);
    const { data: _d, ...rest } = file;
    return { file: rest, ...WROTE };
  },
  file: (f, _b, q) => {
    const x = f.one(q.get("ticket")!).files.find((y) => y.id === Number(q.get("id")));
    if (!x) throw new Refused("ファイルなし");
    return { name: x.name, type: x.type, data: x.data };
  },
  detach: (f, b) => {
    const w = f.one(b.ticket);
    w.files = w.files.filter((x) => x.id !== b.id);
    return WROTE;
  },
  watch: (f, b) => {
    const w = f.one(b.ticket);
    w.watchers = w.watchers.filter((u) => u !== f.user).concat(b.on ? [f.user] : []);
    f.rows.set(b.ticket, { ...f.rows.get(b.ticket)!, watching: b.on });
    return { watching: b.on };
  },
  read: (f, b) => {
    f.rows.set(b.ticket, { ...f.rows.get(b.ticket)!, unread: false });
    f.notices = f.notices.map((n) => (n.ticket === b.ticket ? { ...n, unread: false } : n));
    return {};
  },
  same: (f, b) => {
    const w = f.one(b.ticket);
    if (!w.same.includes(f.user)) w.same.push(f.user);
    return { count: f.put(b.ticket, { sameCount: f.rows.get(b.ticket)!.sameCount + 1 }).sameCount };
  },
  project_save: (f, b) => {
    const h = f.home;
    let p = h.projects.find((x) => x.id === b.id);
    if (!p) {
      if (!b.set?.name?.trim()) throw new Refused("プロジェクトの名前を入力");
      p = {
        id: b.newId, name: "", description: "", color: "blue", template: b.template ?? "EMPTY", owner: f.user, managers: [f.user], createAll: true, createTeams: [], workAll: true, workTeams: [], viewMode: "ALL", maxLevel: "",
        archived: false, order: h.projects.length + 1, revision: 0, can: { create: true, work: true, manage: true },
      };
      h.projects.push(p);
      const t = h.templates.find((x) => x.id === (b.template ?? "EMPTY"));
      for (const o of t?.options ?? []) h.options.push({ ...o, id: f.id("TO-"), project: p.id });
    } else if (b.revision !== undefined && b.revision !== p.revision) {
      throw new Refused("ほかの人が先に変更（読み直してから、もう一度）");
    }
    Object.assign(p, b.set, { revision: p.revision + 1 });
    if (b.options) {
      const kept = (b.options as Option[]).map((o) => ({ ...o, id: o.id || f.id("TO-"), project: p!.id }));
      for (const old of h.options.filter((o) => o.project === p!.id && o.type === "STATE" && !kept.some((k) => k.id === o.id))) {
        for (const r of [...f.rows.values()].filter((x) => x.state === old.id)) {
          const to = b.moves?.[old.id];
          if (!to) throw new Refused(`「${old.name}」のチケットの移し先を選択`);
          h.options = [...h.options.filter((o) => o.project !== p!.id), ...kept];
          f.apply(r.id, { state: to });
        }
      }
      h.options = [...h.options.filter((o) => o.project !== p!.id), ...kept];
    }
    return { project: p, options: h.options.filter((o) => o.project === p!.id), ...WROTE };
  },
  notices: (f) => ({ items: f.notices, unread: f.notices.filter((n) => n.unread).length, at: f.now() }),
  notices_read: (f) => {
    f.notices = f.notices.map((n) => ({ ...n, unread: false }));
    return {};
  },
  draft: (f, b) => Object.entries(f.drafts).find(([word]) => b.text.includes(word))?.[1].words
    ?? { set: { title: b.text.split(/[。\n]/)[0], body: b.text }, read: [{ field: "title", words: "最初の文" }, { field: "body", words: "" }], dropped: [], notes: [] },
  similar: (f, _b, q) => {
    const title = q.get("title") ?? "";
    return { rows: [...f.rows.values()].filter((r) => r.stateClass !== "DONE" && ((q.get("code") && r.errorCode === q.get("code")) || (title.length > 3 && r.title.includes(title.slice(0, 6))))).slice(0, 5) };
  },
  search: (f, _b, q) => {
    const words = (q.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (t: string) => words.every((w) => t.toLowerCase().includes(w));
    const hits: { id: string; where: string; text: string }[] = [];
    for (const r of f.rows.values()) {
      const w = f.one(r.id);
      if (hit(`${r.no} ${r.title}`)) hits.push({ id: r.id, where: "title", text: r.title });
      else if (hit(w.body)) hits.push({ id: r.id, where: "body", text: w.body.slice(0, 80) });
      else for (const c of w.comments) if (hit(c.body)) { hits.push({ id: r.id, where: "comment", text: c.body.slice(0, 80) }); break; }
    }
    return { hits, rows: hits.map((h) => f.rows.get(h.id)) };
  },
  tick: () => ({ made: 0, changed: 0 }),
};

// ---- 見本のデータ -------------------------------------------------------------------------------------------

type O = [name: string, color: Option["color"], stateClass?: StateClass, limit?: number | null, pauses?: boolean];
const options = (project: string, type: Option["type"], list: O[], head: string): Option[] => list.map(([name, color, stateClass, limit, pauses], i) => ({
  id: `${head}${i + 1}`, project, type, name, color, order: i + 1, active: true, ...(type === "STATE" ? { stateClass, limit: limit ?? null, pauses: pauses ?? false } : {}),
}));
const DEV: [O[], O[], O[]] = [
  [["新規", "gray", "TODO"], ["受付済み", "blue", "TODO"], ["対応中", "orange", "DOING", 4], ["確認待ち", "purple", "DOING"], ["保留", "gray", "DOING", null, true], ["完了", "green", "DONE"], ["対応しない", "gray", "DONE"]],
  [["不具合", "red"], ["要望", "blue"], ["質問", "teal"], ["作業", "gray"], ["変更", "orange"]],
  [["観測記録", "gray"], ["撮像依頼", "gray"], ["画像", "gray"], ["ダッシュボード", "gray"], ["サーバー", "gray"], ["基礎情報", "gray"], ["通報", "gray"], ["ヘルプ", "gray"]],
];
const WORK: [O[], O[], O[]] = [
  [["依頼", "gray", "TODO"], ["作業中", "orange", "DOING", 6], ["上長確認", "purple", "DOING", null, true], ["完了", "green", "DONE"], ["取りやめ", "gray", "DONE"]],
  [["依頼", "blue"], ["調整", "teal"], ["報告", "purple"]], [],
];
const AI: [O[], O[], O[]] = [
  [["候補", "gray", "TODO"], ["データ準備", "orange", "DOING"], ["学習中", "blue", "DOING", 1], ["評価", "purple", "DOING"], ["公開", "green", "DONE"], ["中止", "gray", "DONE"]],
  [["改善", "blue"], ["学習", "purple"], ["評価", "orange"], ["調査", "teal"]], [],
];
const template = (id: "DEV" | "WORK" | "AI" | "EMPTY", name: string, about: string, [s, k, p]: [O[], O[], O[]]) => ({
  id, name, about, options: [...options("", "STATE", s, `${id}-S`), ...options("", "KIND", k, `${id}-K`), ...options("", "PART", p, `${id}-P`)],
});

function sampleHome(user: string, now: number): Home {
  const base = { description: "", owner: "sato", viewMode: "ALL" as const, maxLevel: "", archived: false, revision: 1 };
  const of = (project: string, head: string, [s, k, p]: [O[], O[], O[]]) => [...options(project, "STATE", s, `${head}S`), ...options(project, "KIND", k, `${head}K`), ...options(project, "PART", p, `${head}P`)];
  return {
    user, developer: false, now,
    people: [["sato", "佐藤"], ["suzuki", "鈴木"], ["tanaka", "田中"], ["takahashi", "高橋"], ["ito", "伊藤"], ["kobayashi", "小林"]].map(([u, name]) => ({ user: u, name })),
    teams: [{ id: "TEAM-0001", name: "解析班", parent: "", mine: false }, { id: "TEAM-0002", name: "解析 1 班", parent: "TEAM-0001", mine: true }, { id: "TEAM-0003", name: "解析 2 班", parent: "TEAM-0001", mine: false }, { id: "TEAM-0004", name: "業務調整", parent: "", mine: true }],
    projects: [
      { ...base, id: "TP-DEV00001", name: "MIKAGE の開発", description: "MIKAGE の不具合・要望・作業", color: "blue", template: "DEV", managers: ["sato", "suzuki"], createAll: true, createTeams: [], workAll: false, workTeams: ["TEAM-0002"], order: 1, can: { create: true, work: true, manage: true } },
      { ...base, id: "TP-WORK0001", name: "業務管理", color: "teal", template: "WORK", managers: ["sato"], createAll: false, createTeams: ["TEAM-0002", "TEAM-0003"], workAll: false, workTeams: ["TEAM-0004"], order: 2, can: { create: true, work: true, manage: true } },
      { ...base, id: "TP-AI000001", name: "AI 管理", color: "purple", template: "AI", managers: ["suzuki"], createAll: false, createTeams: ["TEAM-0002"], workAll: true, workTeams: [], order: 3, can: { create: true, work: true, manage: false } },
    ],
    options: [...of("TP-DEV00001", "D", DEV), ...of("TP-WORK0001", "W", WORK), ...of("TP-AI000001", "A", AI)],
    plans: [
      { id: "TN-00000001", project: "TP-DEV00001", type: "SPRINT", name: "1 月前半", goal: "保存の失敗をなくす", start: at(now, -3, 0), end: dayEnd(now + 10 * DAY), status: "ACTIVE", notes: "", order: 1 },
      { id: "TN-00000002", project: "TP-DEV00001", type: "RELEASE", name: "1 月リリース", goal: "", start: null, end: dayEnd(now + 20 * DAY), status: "PLANNED", notes: "", order: 1 },
    ],
    settings: [],
    templates: [template("DEV", "開発管理", "不具合・要望・作業を、受付から完了まで", DEV), template("WORK", "業務管理", "依頼・調整・報告を、上長の確認まで", WORK), template("AI", "AI 管理", "モデルの改善・学習・評価・公開", AI),
      template("EMPTY", "空", "状態は「未着手・進行中・完了」だけ", [[["未着手", "gray", "TODO"], ["進行中", "orange", "DOING"], ["完了", "green", "DONE"]], [["作業", "gray"]], []])],
    feedbackProject: "TP-DEV00001", attachments: true, fileMax: 10 * 1024 * 1024, levels: true, maxLevels: true, notices: true, noticeGroup: true,
  };
}

function sampleRows(f: TicketsFake): void {
  const now = f.now();
  const make = (no: number, project: string, head: string, title: string, kind: number, state: number, priority: Row["priority"], assignee: string, more: Partial<Row> = {}): Row => {
    const id = `TK-${String(no).padStart(8, "0")}`;
    const o = f.option(`${head}S${state}`)!;
    const reportedAt = now - (150 - no) * 5 * HOUR;
    const r: Row = {
      id, no: `TKT-${String(no).padStart(6, "0")}`, project, title, kind: `${head}K${kind}`, state: o.id, stateClass: o.stateClass!, priority, impact: "", assignee, reporter: "ito", reportedAt,
      part: "", labels: [], start: null, due: null, foundVersion: "", fixedVersion: "", parent: "", sprint: "", release: "", estimate: null, spent: null, rank: no, responseDue: null,
      respondedAt: o.stateClass === "TODO" ? null : reportedAt + 12 * MIN, resolveDue: null, closedAt: o.stateClass === "DONE" ? now - (150 - no) * HOUR : null, pausedAt: o.pauses ? now - DAY : null, approval: "",
      errorCode: "", level: "", sameCount: 0, custom: {}, activityAt: now - (150 - no) * HOUR, revision: 1, unread: false, watching: false, blocked: false, blockedBy: [], ...more,
    };
    f.rows.set(id, r);
    f.one(id).watchers.push(...new Set([r.reporter, ...(assignee ? [assignee] : []), ...(r.watching ? [f.user] : [])]));
    f.one(id).changes.push({ id: f.id("TH-"), action: "CREATE", actor: r.reporter, at: reportedAt, note: "", changes: [] });
    return r;
  };
  const dev = (no: number, title: string, kind: number, state: number, p: Row["priority"], who: string, more: Partial<Row> = {}) => make(no, "TP-DEV00001", "D", title, kind, state, p, who, more);
  const r128 = dev(128, "観測記録の保存がサーバーで断られる", 1, 3, "URGENT", "sato", {
    part: "DP1", impact: "STOP", errorCode: "E305", sameCount: 3, resolveDue: now + 80 * MIN + 30_000, responseDue: now - 60 * MIN, watching: true, foundVersion: "0.4.0.20261225", release: "TN-00000002", sprint: "TN-00000001",
    estimate: 3, spent: 1.5, activityAt: now - 5 * MIN, labels: ["本番"],
  });
  dev(131, "ダッシュボードの地図で凡例が切れる", 1, 2, "HIGH", "suzuki", { part: "DP4", resolveDue: at(now, 3, 17), respondedAt: now - DAY, impact: "HARD", unread: true });
  dev(130, "撮像依頼の一覧にチームの列がほしい", 2, 1, "MIDDLE", "", { part: "DP2", responseDue: now + 3 * HOUR + 30_000, unread: true, reporter: "sato", watching: true });
  const r127 = dev(127, "新しい SAR 衛星のモードを登録", 4, 3, "MIDDLE", "tanaka", { part: "DP6", due: dayEnd(now + 5 * DAY), sprint: "TN-00000001" });
  dev(124, "カタログのサービスを別のサーバーへ移す", 5, 4, "HIGH", "sato", { part: "DP5", due: dayEnd(now + 6 * DAY), approval: "WAITING", release: "TN-00000002" });
  const r119 = dev(119, "共有フォルダの読み取りが遅い日がある", 1, 3, "MIDDLE", "suzuki", { part: "DP5", due: dayEnd(now + 12 * DAY) });
  dev(121, "大きな NITF を開くと地図が白いまま", 1, 5, "HIGH", "takahashi", { part: "DP3", blocked: true, blockedBy: [r119.id], labels: ["NITF"] });
  dev(117, "ArcGIS Server の証明書の更新", 4, 2, "HIGH", "sato", { part: "DP5", due: dayEnd(now - 2 * DAY) });
  dev(116, "引き継ぎメモを印刷したい", 2, 2, "LOW", "", { part: "DP1" });
  dev(112, "ヘルプの検索で「継続」が出ない", 1, 4, "LOW", "tanaka", { part: "DP8", due: dayEnd(now + 14 * DAY) });
  dev(109, "通報の書式に項目を 1 つ足す", 4, 2, "MIDDLE", "takahashi", { part: "DP7", due: dayEnd(now + 15 * DAY) });
  dev(120, "地図に昼と夜の境目を重ねたい", 2, 6, "MIDDLE", "suzuki", { part: "DP4", reporter: "sato", watching: true });
  dev(98, "画素の列の桁数を確かめる", 4, 6, "MIDDLE", "sato", { part: "DP1" });
  for (const [i, t] of ["モードの名前を決める", "軌道要素を登録", "撮像の上限を登録", "担当に知らせる"].entries()) dev(132 + i, t, 4, i < 2 ? 6 : 1, "MIDDLE", i < 2 ? "tanaka" : "", { parent: r127.id });
  const work = (no: number, title: string, kind: number, state: number, p: Row["priority"], who: string, more: Partial<Row> = {}) => make(no, "TP-WORK0001", "W", title, kind, state, p, who, more);
  work(140, "週の報告の書式をそろえる", 3, 1, "MIDDLE", "", { due: dayEnd(now + 4 * DAY) });
  work(138, "来月の当番表を作る", 2, 2, "HIGH", "sato", { due: dayEnd(now) });
  work(137, "見学の対応", 1, 3, "MIDDLE", "ito", {});
  work(110, "年末の連絡網の更新", 2, 4, "LOW", "sato", {});
  const ai = (no: number, title: string, kind: number, state: number, p: Row["priority"], who: string, more: Partial<Row> = {}) => make(no, "TP-AI000001", "A", title, kind, state, p, who, more);
  ai(141, "小さい船まで検出の対象を広げる", 1, 1, "MIDDLE", "", { labels: ["船舶"] });
  ai(143, "雲の影を車両と間違える", 1, 1, "HIGH", "", { labels: ["車両"] });
  ai(145, "夜間の SAR で使えるか試す", 4, 1, "LOW", "", { labels: ["SAR"] });
  ai(136, "港の車両の教師データを 300 件足す", 2, 2, "HIGH", "tanaka");
  ai(139, "車両の検出モデル 5 回目の学習", 2, 3, "MIDDLE", "suzuki", { due: dayEnd(now + 3 * DAY) });
  ai(129, "航空機の検出モデルの精度評価", 3, 4, "HIGH", "sato");
  ai(125, "建物の抽出を人の結果と比べる", 3, 4, "MIDDLE", "takahashi");
  ai(118, "車両の検出モデル 4 回目の学習", 2, 5, "MIDDLE", "suzuki");
  ai(111, "船舶の検出のしきい値を見直す", 3, 5, "MIDDLE", "sato");

  const w = f.one(r128.id);
  w.body = "2 点で入力して「保存」を押すと、毎回同じ画像で失敗する。ほかの画像は保存できる。";
  w.context = { version: "0.4.0.20261225", qgis: "3.34.12", os: "Windows 11", error: "E305", detail: "サーバーが保存を受け付けない（ORA-01438）", image: { id: "IMG-20261227-0412", name: "IMG-20261227-0412" }, log: Array.from({ length: 20 }, (_, i) => `14:0${Math.floor(i / 4)}:${String((i * 7) % 60).padStart(2, "0")} ${i === 19 ? "error 保存 E305 ORA-01438" : "open 画像を開く"}`), screen: "観測記録" };
  w.files.push({ id: 1, name: "手順.pdf", type: "application/pdf", size: 24_000, data: Buffer.from("%PDF-1.4 見本").toString("base64") }, { id: 2, name: "画面.png", type: "image/png", size: 68, data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" });
  w.changes.push({ id: f.id("TH-"), action: "UPDATE", actor: "sato", at: now - 50 * MIN, note: "", changes: [{ field: "state", label: "状態", from: "受付済み", to: "対応中" }] });
  w.comments.push(
    { id: f.id("TC-"), author: "sato", body: "桁数を超えた列は PIXEL_X。@suzuki 列の桁数を確認してください。", at: now - 52 * MIN, editedAt: null, mentions: ["suzuki"], files: [], mine: false, canDelete: false },
    { id: f.id("TC-"), author: "suzuki", body: "桁数を広げる手順を付けました。", at: now - 5 * MIN, editedAt: null, mentions: [], files: [1], mine: false, canDelete: false },
  );
  w.links.push({ id: f.id("TL-"), type: "RELATED", direction: "out", ticket: f.rows.get("TK-00000098")!, item: null, user: "sato", at: now - HOUR });
  const note = (ticket: string, kind: Notice["kind"], by: string, ago: number, text: string, unread = true) => {
    const r = f.rows.get(ticket)!;
    f.notices.push({ id: f.id("TV-"), ticket, no: r.no, title: r.title, project: r.project, kind, by, at: now - ago, text, unread });
  };
  note(r128.id, "COMMENT", "suzuki", 5 * MIN, "桁数を広げる手順を付けました。");
  note("TK-00000130", "STATE", "suzuki", 40 * MIN, "状態を「新規」に");
  note("TK-00000117", "DUE", "", 2 * HOUR, "期限を 2 日超過");
  note("TK-00000124", "APPROVAL", "tanaka", DAY, "承認の申請", false);
}

// ---- ページを配る -----------------------------------------------------------------------------------------------

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(HERE, "..", "..", "dist");
const KINDS: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", wasm: "application/wasm" };

/** ビルドしたページと、MIKAGE の窓口の見本（127.0.0.1: ページは MIKAGE から開いたと見なす）。 */
export async function serveTickets(fake: TicketsFake, port = 0, config: Record<string, unknown> = {}): Promise<{ url: string; server: Server }> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (status: number, v: unknown) => res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(v));
    if (url.pathname.startsWith("/mikage/")) {
      const parts: Buffer[] = [];
      for await (const b of req) parts.push(b as Buffer);
      const text = Buffer.concat(parts).toString();
      const path = url.pathname.slice("/mikage/".length);
      if (path === "config") return void json(200, { name: "見本.json", config: { services: {}, ...config }, problem: "", inputs: true, tickets: true, ticketDraft: true, server: "fake" });
      if (path === "alive") return void json(200, { server: "fake", page: "" });
      if (path !== "ticket-draft" && !path.startsWith("input/tickets/")) return void json(path === "audit" ? 200 : 404, {});
      try {
        json(200, path === "ticket-draft" ? fake.model(JSON.parse(text)) : fake.handle(req.method ?? "GET", path.slice("input/tickets/".length), url.searchParams, text ? JSON.parse(text) : null));
      } catch (e) {
        if (!(e instanceof Refused)) console.error(e);
        json(e instanceof Refused ? 400 : 500, { error: { message: (e as Error).message } });
      }
      return;
    }
    const name = url.pathname === "/" ? "index.html" : /^\/assets\/[\w.-]+$/.exec(url.pathname)?.[0].slice(1);
    const file = name ? join(DIST, name) : "";
    if (!file || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": KINDS[file.split(".").at(-1)!] ?? "application/octet-stream" }).end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(port, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, server };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void serveTickets(new TicketsFake(), Number(process.env.PORT || 8799)).then(({ url }) => console.log(`${url}#tickets`));
}
