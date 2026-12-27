// チケットの窓口の見本の続き（./tickets-fake.ts に足す）: 計画・まとめて編集・つながり・作業時間・承認・設定・レポート・修正の依頼文・リリースノート。
// 手で見るとき: npm run build のあと node tests/e2e/tickets-fake-more.ts（アドレスを出す）。
import { fileURLToPath } from "node:url";
import type { Link, Plan, Report, Row, Setting, TicketSet } from "../../src/tickets/api.ts";
import { Refused, TicketsFake, serveTickets } from "./tickets-fake.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;
const dayStart = (ms: number) => Math.floor((ms + JST) / DAY) * DAY - JST;
const dayEnd = (ms: number) => dayStart(ms) + DAY - 1000;
const WROTE = { wrote: ["https://example.invalid/TBL_TICKET"] };
const DEV = "TP-DEV00001";

interface ApprovalBody { kinds: string[]; states: string[]; users: string[]; teams: string[]; count: number; self: boolean }

/** 段 2・3 の頼みに答えるようにし、見本のデータも足す。 */
export function withMore(f: TicketsFake): TicketsFake {
  const now = f.now();
  const id = (no: number) => `TK-${String(no).padStart(8, "0")}`;
  const approvalOf = (r: Row) => f.home.settings.find((s) => s.project === r.project && s.type === "APPROVAL" && s.active)?.body as ApprovalBody | undefined;
  const teamsOf = () => f.home.teams.filter((t) => t.mine).map((t) => t.id);
  const can = f.can.bind(f);
  f.can = (r) => {
    const a = approvalOf(r);
    const needs = Boolean(a && a.states.length && (!a.kinds.length || a.kinds.includes(r.kind)));
    const w = f.one(r.id);
    const asked = [...w.changes].reverse().find((c) => c.action === "REQUEST")?.actor;
    return {
      ...can(r), request: needs && can(r).work && r.stateClass !== "DONE" && ["", "NEEDED", "RETURNED"].includes(r.approval),
      approve: needs && r.approval === "WAITING" && !w.approvals.some((x) => x.user === f.user) && (a!.self || asked !== f.user) && (a!.users.includes(f.user) || a!.teams.some((t) => teamsOf().includes(t))),
    };
  };
  const block = (r: Row) => {
    const list = f.one(r.id).links.filter((l) => l.type === "BLOCKS" && l.direction === "in" && l.ticket).map((l) => l.ticket!.id);
    f.put(r.id, { blockedBy: list, blocked: list.some((x) => f.rows.get(x)?.stateClass !== "DONE") });
  };
  const link = (newId: string, from: Row, type: Link["type"], to: Row | null, item: Link["item"] = null) => {
    if (to?.id === from.id) throw new Refused("自分自身にはつなげない");
    if (to && f.one(from.id).links.some((l) => l.type === type && l.ticket?.id === to.id)) throw new Refused("すでにつながっている");
    f.one(from.id).links.push({ id: newId, type, direction: "out", ticket: to, item, user: f.user, at: f.now() });
    if (to) {
      f.one(to.id).links.push({ id: newId, type, direction: "in", ticket: from, item: null, user: f.user, at: f.now() });
      if (type === "BLOCKS") block(to);
    }
    f.change(from.id, "LINK", [], to ? `${to.no} とつなぐ` : `${item!.name} とつなぐ`);
    f.put(from.id, {});
  };

  Object.assign(f.more, {
    bulk: (_: TicketsFake, b: { ids: string[]; set: TicketSet; addLabels?: string[]; removeLabels?: string[]; note?: string }) => {
      const rows: Row[] = [];
      const refused: { id: string; no: string; why: string }[] = [];
      for (const x of b.ids) {
        const r = f.find(x);
        if (!f.can(r).work) refused.push({ id: r.id, no: r.no, why: "変更不可（進める人以外）" });
        else {
          const labels = [...new Set([...r.labels, ...(b.addLabels ?? [])])].filter((l) => !b.removeLabels?.includes(l));
          rows.push(f.apply(r.id, { ...b.set, ...(b.addLabels || b.removeLabels ? { labels } : {}) }, b.note));
        }
      }
      return { rows, refused, ...WROTE };
    },
    link: (_: TicketsFake, b: { newId: string; ticket: string; type: Link["type"]; to?: string; item?: Link["item"] }) => {
      link(b.newId, f.find(b.ticket), b.type, b.to ? f.find(b.to) : null, b.item ?? null);
      return WROTE;
    },
    unlink: (_: TicketsFake, b: { id: string }) => {
      for (const [x, w] of f.whole) {
        if (!w.links.some((l) => l.id === b.id)) continue;
        w.links = w.links.filter((l) => l.id !== b.id);
        block(f.rows.get(x)!);
      }
      return WROTE;
    },
    work: (_: TicketsFake, b: { newId: string; ticket: string; at: number; hours: number; note?: string }) => {
      const r = f.find(b.ticket);
      if (!(b.hours > 0)) throw new Refused("時間は 0 より大きく");
      f.one(r.id).works.push({ id: b.newId, user: f.user, at: b.at, hours: b.hours, note: b.note ?? "", mine: true });
      return { spent: f.put(r.id, { spent: (r.spent ?? 0) + b.hours }).spent, ...WROTE };
    },
    work_delete: (_: TicketsFake, b: { id: string }) => {
      for (const [x, w] of f.whole) {
        const one = w.works.find((y) => y.id === b.id);
        if (!one) continue;
        w.works = w.works.filter((y) => y.id !== b.id);
        return { spent: f.put(x, { spent: Math.max(0, (f.rows.get(x)!.spent ?? 0) - one.hours) }).spent, ...WROTE };
      }
      throw new Refused("作業時間の記録なし");
    },
    approval: (_: TicketsFake, b: { ticket: string; action: "request" | "approve" | "return"; note?: string }) => {
      const r = f.find(b.ticket);
      const w = f.one(r.id);
      if (b.action === "return" && !b.note?.trim()) throw new Refused("差し戻しの理由を入力");
      if (!f.can(r)[b.action === "request" ? "request" : "approve"]) throw new Refused("この操作は不可");
      if (b.action === "request") w.approvals = [];
      if (b.action === "approve") w.approvals.push({ user: f.user, at: f.now(), note: b.note ?? "" });
      f.change(r.id, b.action === "request" ? "REQUEST" : b.action === "approve" ? "APPROVE" : "RETURN", [], b.note ?? "");
      const next = b.action === "request" ? "WAITING" : b.action === "return" ? "RETURNED" : w.approvals.length >= approvalOf(r)!.count ? "APPROVED" : "WAITING";
      return { ticket: f.put(r.id, { approval: next }), ...WROTE };
    },
    plan_save: (_: TicketsFake, b: { id?: string; newId?: string; project: string; set: Partial<Plan> }) => {
      let p = f.home.plans.find((x) => x.id === (b.id ?? b.newId));
      if (!p) f.home.plans.push(p = { id: b.newId!, project: b.project, type: "SPRINT", name: "", goal: "", start: null, end: null, status: "PLANNED", notes: "", order: f.home.plans.length + 1 });
      Object.assign(p, b.set);
      return { plan: p, ...WROTE };
    },
    plan_delete: (_: TicketsFake, b: { id: string }) => {
      const p = f.home.plans.find((x) => x.id === b.id)!;
      f.home.plans = f.home.plans.filter((x) => x.id !== b.id);
      for (const r of [...f.rows.values()]) if (r.sprint === b.id || r.release === b.id) f.put(r.id, { [p.type === "SPRINT" ? "sprint" : "release"]: "" }, false);
      return WROTE;
    },
    plan_finish: (_: TicketsFake, b: { id: string; to?: string }) => {
      const p = f.home.plans.find((x) => x.id === b.id)!;
      const field = p.type === "SPRINT" ? "sprint" : "release";
      const left = [...f.rows.values()].filter((r) => r[field] === b.id && r.stateClass !== "DONE");
      for (const r of left) f.put(r.id, { [field]: b.to ?? "" }, false);
      p.status = "DONE";
      return { plan: p, moved: left.length, ...WROTE };
    },
    setting_save: (_: TicketsFake, b: { id?: string; newId?: string; revision?: number; project: string; type: string; set: Partial<Setting> }) => {
      const single = ["SLA", "FLOW", "FIELD", "APPROVAL"].includes(b.type);
      let s = f.home.settings.find((x) => (b.id ? x.id === b.id : single ? x.project === b.project && x.type === b.type : x.id === b.newId));
      if (b.id && !s) throw new Refused("設定なし（削除済み）");
      if (s && b.revision !== undefined && b.revision !== s.revision) throw new Refused("ほかの人が先に変更（読み直してから、もう一度）");
      if (!s) f.home.settings.push(s = { id: b.newId!, project: b.project, type: b.type, name: "", owner: f.user, shared: false, active: true, body: {}, ranAt: null, order: f.home.settings.length + 1, revision: 0 });
      Object.assign(s, b.set, { revision: s.revision + 1 });
      return { setting: s, ...WROTE };
    },
    setting_delete: (_: TicketsFake, b: { id: string }) => {
      f.home.settings = f.home.settings.filter((x) => x.id !== b.id);
      return WROTE;
    },
    report: (_: TicketsFake, _b: unknown, q: URLSearchParams) => report(f, q.get("project") ?? "", Number(q.get("from")), Number(q.get("to"))),
    burndown: (_: TicketsFake, _b: unknown, q: URLSearchParams) => {
      const p = f.home.plans.find((x) => x.id === q.get("plan"))!;
      const own = [...f.rows.values()].filter((r) => r.sprint === p.id || r.release === p.id);
      const done = own.filter((r) => r.stateClass === "DONE").length;
      const days: { at: number; open: number; ideal: number; hours: number }[] = [];
      if (p.start !== null && p.end !== null) {
        const n = Math.round((dayStart(p.end) - dayStart(p.start)) / DAY);
        for (let i = 0; i <= n; i++) {
          const at = dayEnd(p.start + i * DAY);
          if (dayStart(at) > now) break;
          const open = own.filter((r) => r.closedAt === null || r.closedAt > at);
          days.push({ at, open: open.length, ideal: own.length * (1 - i / n), hours: open.reduce((s, r) => s + (r.estimate ?? 0), 0) });
        }
      }
      return { days, total: own.length, done };
    },
    brief: (_: TicketsFake, _b: unknown, q: URLSearchParams) => {
      const r = f.find(q.get("ticket")!);
      return { name: `修正の依頼文_${r.no}.md`, text: `# ${r.no} ${r.title}\n\n## 起きていること\n\n${f.one(r.id).body || "（内容なし）"}\n\n## 環境\n\n- エラー: ${r.errorCode || "なし"}\n` };
    },
    release_notes: (_: TicketsFake, _b: unknown, q: URLSearchParams) => {
      const p = f.home.plans.find((x) => x.id === q.get("plan"))!;
      const own = [...f.rows.values()].filter((r) => r.release === p.id && r.stateClass === "DONE");
      const kinds = [...new Set(own.map((r) => r.kind))];
      return { name: `リリースノート_${p.name}.md`, text: `# ${p.name}\n\n${kinds.map((k) => `## ${f.option(k)?.name}\n\n${own.filter((r) => r.kind === k).map((r) => `- ${r.title}（${r.no}）`).join("\n")}\n`).join("\n")}` };
    },
  });

  // ---- 見本のデータ ----
  f.home.plans.push(
    { id: "TN-00000003", project: DEV, type: "SPRINT", name: "1 月後半", goal: "", start: dayStart(now + 11 * DAY), end: dayEnd(now + 24 * DAY), status: "PLANNED", notes: "", order: 2 },
    { id: "TN-00000004", project: DEV, type: "SPRINT", name: "12 月後半", goal: "", start: dayStart(now - 17 * DAY), end: dayEnd(now - 4 * DAY), status: "DONE", notes: "", order: 0 },
  );
  const put = (no: number, part: Partial<Row>) => f.put(id(no), part, false);
  put(128, { start: dayStart(now - 2 * DAY), due: dayEnd(now + DAY) });
  put(131, { start: dayStart(now - DAY), due: dayEnd(now + 4 * DAY), sprint: "TN-00000001", estimate: 4 });
  put(127, { start: dayStart(now - 3 * DAY), estimate: 8, spent: 5 });
  put(119, { start: dayStart(now + DAY), estimate: 16, sprint: "TN-00000001" });
  put(121, { start: dayStart(now + 7 * DAY), due: dayEnd(now + 11 * DAY), estimate: 6, release: "TN-00000002" });
  put(117, { start: dayStart(now - 6 * DAY), estimate: 2 });
  put(124, { start: dayStart(now + 2 * DAY) });
  put(120, { sprint: "TN-00000004", release: "TN-00000002", estimate: 5, spent: 6, start: dayStart(now - 12 * DAY), due: dayEnd(now - 5 * DAY), closedAt: now - 6 * DAY });
  put(98, { sprint: "TN-00000001", release: "TN-00000002", estimate: 2, spent: 2, start: dayStart(now - 5 * DAY), due: dayEnd(now - DAY), closedAt: now - DAY });
  put(132, { due: dayEnd(now), start: dayStart(now - 2 * DAY), closedAt: now - DAY });
  put(133, { due: dayEnd(now + DAY), start: dayStart(now), closedAt: now - 2 * HOUR });
  put(134, { due: dayEnd(now + 3 * DAY), start: dayStart(now + 2 * DAY) });
  put(135, { due: dayEnd(now + 5 * DAY), start: dayStart(now + 5 * DAY) });
  f.one(id(119)).links.push({ id: "TL-90000001", type: "BLOCKS", direction: "out", ticket: f.rows.get(id(121))!, item: null, user: "suzuki", at: now - DAY });
  f.one(id(121)).links.push({ id: "TL-90000001", type: "BLOCKS", direction: "in", ticket: f.rows.get(id(119))!, item: null, user: "suzuki", at: now - DAY });
  f.one(id(128)).links.push({ id: "TL-90000002", type: "ITEM", direction: "out", ticket: null, item: { kind: "image", id: "IMG-20261227-0412", name: "IMG-20261227-0412" }, user: "sato", at: now - HOUR });
  f.one(id(128)).works.push({ id: "TW-90000001", user: "suzuki", at: now - DAY, hours: 1, note: "原因の調査", mine: false }, { id: "TW-90000002", user: "sato", at: now - 3 * HOUR, hours: 0.5, note: "", mine: true });
  const setting = (n: number, type: string, name: string, body: object, more: Partial<Setting> = {}): void => void f.home.settings.push({ id: `TG-9000000${n}`, project: DEV, type, name, owner: "sato", shared: true, active: true, body, ranAt: null, order: n, revision: 1, ...more });
  setting(1, "SLA", "", { hours: { from: "09:00", to: "18:00", days: [1, 2, 3, 4, 5], holidays: ["2027-01-01"] }, targets: { URGENT: { response: 60, resolve: 480 }, HIGH: { response: 240, resolve: 1440 }, MIDDLE: { response: 540 } } });
  setting(2, "APPROVAL", "", { kinds: ["DK5"], states: ["DS6"], users: ["tanaka", "sato"], teams: ["TEAM-0004"], count: 2, self: false });
  setting(3, "FIELD", "", { fields: [{ id: "F1", name: "再現の手順", type: "long", kinds: ["DK1"] }, { id: "F2", name: "影響する人数", type: "number", help: "およその人数" }, { id: "F3", name: "環境", type: "choice", choices: ["本番", "検証", "手元"] }], required: { DS6: ["fixedVersion"] }, hidden: [] });
  setting(4, "RULE", "緊急は佐藤へ", { on: "CREATE", if: [{ field: "priority", op: "is", value: "URGENT" }], then: [{ do: "set", field: "assignee", value: "sato" }, { do: "label", value: "緊急対応" }] }, { ranAt: now - 5 * HOUR });
  setting(5, "TEMPLATE", "衛星のモードを足す", { set: { title: "新しいモードを登録", kind: "DK4", part: "DP6" }, children: [{ title: "モードの名前を決める" }, { title: "撮像の上限を登録" }] });
  setting(6, "REPEAT", "週次の点検", { every: "WEEK", n: 1, days: [1], at: "09:00", from: dayStart(now - 30 * DAY), dueDays: 2, set: { title: "サーバーの空き容量を確かめる", kind: "DK4", part: "DP5" }, children: [] }, { ranAt: now - 6 * DAY });
  f.home.settings.push({ id: "TG-90000007", project: DEV, type: "SEARCH", name: "本番の不具合", owner: "suzuki", shared: true, active: true, body: { view: "list", filter: { state: ["@open"], kind: ["DK1"] }, sort: { key: "priority", desc: false }, q: "" }, ranAt: null, order: 1, revision: 1 });
  f.put(id(124), {}, false);
  f.one(id(124)).changes.push({ id: "TH-90000001", action: "REQUEST", actor: "tanaka", at: now - DAY, note: "移す日は 1/6 の夜", changes: [] });
  return f;
}

function report(f: TicketsFake, project: string, from: number, to: number): Report {
  const own = [...f.rows.values()].filter((r) => !project || r.project === project);
  const inside = (ms: number | null) => ms !== null && ms >= from && ms <= to;
  const days: Report["days"] = [];
  // 日ごとの数は、番号から決まる波にする（見た目の確認用。合計は下の数と合わない）
  for (let at = dayEnd(from), i = 0; at <= dayEnd(to); at += DAY, i++) days.push({ at, created: 2 + ((i * 7) % 5), closed: 1 + ((i * 5) % 6), todo: 14 + ((i * 3) % 7), doing: 6 + ((i * 2) % 4), done: 30 + i * 2 });
  const count = (key: (r: Row) => string[], name: (k: string) => string) => [...new Set(own.flatMap(key))].map((k) => {
    const list = own.filter((r) => key(r).includes(k));
    return { key: k, name: name(k), open: list.filter((r) => r.stateClass !== "DONE").length, closed: list.filter((r) => inside(r.closedAt)).length };
  });
  const option = (k: string) => f.option(k)?.name ?? "なし";
  const word: Record<string, string> = { URGENT: "緊急", HIGH: "高", MIDDLE: "中", LOW: "低" };
  return {
    days, open: own.filter((r) => r.stateClass !== "DONE").length, created: 41, closed: 37, overdue: own.filter((r) => r.stateClass !== "DONE" && r.due !== null && r.due < f.now()).length, reopened: 2,
    leadHours: { median: 31.5, p90: 146 }, sla: { response: { met: 33, missed: 5 }, resolve: { met: 21, missed: 9 } },
    by: {
      kind: count((r) => [r.kind], option), part: count((r) => [r.part], option), state: count((r) => [r.state], option), priority: count((r) => [r.priority], (k) => word[k]),
      assignee: count((r) => [r.assignee], (k) => (k ? f.name(k) : "担当なし")), label: count((r) => r.labels, (k) => k), project: count((r) => [r.project], (k) => f.project(k)?.name ?? ""),
    },
    hours: [{ user: "sato", hours: 21.5 }, { user: "suzuki", hours: 17 }, { user: "tanaka", hours: 9.5 }, { user: "takahashi", hours: 4 }],
    velocity: [{ plan: "a", name: "11 月前半", done: 9, hours: 38 }, { plan: "b", name: "11 月後半", done: 12, hours: 45 }, { plan: "c", name: "12 月前半", done: 8, hours: 40 }, { plan: "TN-00000004", name: "12 月後半", done: 14, hours: 52 }],
    errors: [{ code: "E305", tickets: 2, same: 5 }, { code: "E217", tickets: 1, same: 2 }],
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void serveTickets(withMore(new TicketsFake()), Number(process.env.PORT || 8799)).then(({ url }) => console.log(`${url}#tickets`));
}
