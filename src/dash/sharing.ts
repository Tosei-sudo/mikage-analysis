// ダッシュボードのチームでの共有の決まり（DOM なし。単体テストが読む）。書くのは MIKAGE（core/dashboard_sharing.py。
// 表 TBL_DASHBOARD の SHARED_WITH）で、だれが編集できるかも MIKAGE が確かめる。ここは窓と一覧の出し方だけ。
import { type TeamBook, personName, teamsBelow } from "./places";

/** 共有した相手ができること。 */
export type MemberRole = "edit" | "view";
export const MEMBER_ROLES: [MemberRole, string][] = [["edit", "編集できる"], ["view", "見るだけ"]];
/** 開いている人が何か: 作成者・編集できる・見るだけ・共有されていない（"" は設定ファイルを開いて使うときも）。 */
export type DashRole = "owner" | MemberRole | "";

/** 共有の相手（チームは撮像依頼のチームの名前、人はユーザー名）。 */
export interface Member {
  kind: "team" | "user";
  name: string;
  role: MemberRole;
}

const fold = (v: string): string => v.trim().toLowerCase();
export const sameMember = (a: Pick<Member, "kind" | "name">, b: Pick<Member, "kind" | "name">): boolean => a.kind === b.kind && fold(a.name) === fold(b.name);

/** 編集して保存できるか（作成者か「編集できる」相手）。 */
export const canSave = (it: { role: DashRole }): boolean => it.role === "owner" || it.role === "edit";
/** 自分かチームに共有されたもの（一覧の「共有された」）。 */
export const sharedWithMe = (it: { role: DashRole }): boolean => it.role === "edit" || it.role === "view";

/** 相手を足す（もういれば、できることだけ変える）。 */
export function withMember(members: Member[], m: Member): Member[] {
  return members.some((x) => sameMember(x, m)) ? members.map((x) => (sameMember(x, m) ? { ...x, role: m.role } : x)) : [...members, m];
}

/** 一覧の札の言葉（「海上班 ほか 2 と共有」。だれにも共有していなければ ""）。 */
export const sharedWords = (members: Member[]): string => (members.length ? `${members[0].name}${members.length > 1 ? ` ほか ${members.length - 1}` : ""} と共有` : "");

/** 相手の横の説明（チームか、人のチーム）。book は読めていなければ null。 */
export function memberNote(m: Pick<Member, "kind" | "name">, book: TeamBook | null): string {
  if (m.kind === "user") return book ? teamOf(m.name, book) : "";
  const team = book?.teams.find((t) => fold(t.name) === fold(m.name));
  if (book && !team) return "チーム（今はなし。共有は効かない）";
  if (team && !team.active) return "使用停止のチーム（共有は効かない）";
  return team && teamsBelow(book!, team.name).length > 1 ? "チーム・下のチームも含む" : "チーム";
}

/** 人のチーム（主たるチーム。なければ、メンバーになっているチーム）。 */
function teamOf(user: string, book: TeamBook): string {
  const name = personName(user);
  const primary = book.users.find((u) => personName(u.user) === name)?.team;
  return primary || book.teams.filter((t) => t.active && t.members.some((x) => personName(x) === name)).map((t) => t.name).join("・");
}

/** 選べる相手。 */
export interface Offer {
  kind: Member["kind"];
  name: string;
  note: string;
}

/**
 * 打った文字に合う相手（使用中のチーム → 利用者とチームのメンバー）。もういる相手（taken）は出さない。
 * 利用者の表は使い始めた人だけなので、ないユーザー名も最後に「人」として選べる。
 */
export function offersOf(query: string, book: TeamBook | null, taken: Pick<Member, "kind" | "name">[], kinds: Member["kind"][] = ["team", "user"]): Offer[] {
  const q = fold(query);
  const free = (o: Pick<Member, "kind" | "name">) => !taken.some((x) => sameMember(x, o));
  const users = new Map<string, { name: string; also: string }>();
  for (const u of book?.users ?? []) if (u.user.trim()) users.set(fold(u.user), { name: u.user.trim(), also: u.recorder });
  for (const t of book?.teams ?? []) for (const m of t.members) if (m.trim() && !users.has(fold(m))) users.set(fold(m), { name: m.trim(), also: "" });
  const hits = (...texts: string[]) => !q || texts.some((x) => fold(x).includes(q));
  const teams: Offer[] = !kinds.includes("team") ? [] : (book?.teams ?? []).filter((t) => t.active && hits(t.name))
    .map((t) => ({ kind: "team", name: t.name, note: memberNote({ kind: "team", name: t.name }, book) }));
  const people: Offer[] = [...users.values()].filter((u) => hits(u.name, u.also)).sort((a, b) => a.name.localeCompare(b.name, "ja"))
    .map((u) => ({ kind: "user", name: u.name, note: [u.also && fold(u.also) !== fold(u.name) ? u.also : "", memberNote({ kind: "user", name: u.name }, book)].filter(Boolean).join("・") }));
  const out = [...teams, ...people].filter(free);
  const typed: Offer = { kind: "user", name: query.trim(), note: "このユーザー名の人" };
  if (q && free(typed) && !users.has(q) && !(kinds.includes("team") && teams.some((t) => fold(t.name) === q))) out.push(typed);
  return out;
}
