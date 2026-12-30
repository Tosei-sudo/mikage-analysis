// チケットの画面で使う小さな部品: 状態・優先度・人の印、選ぶ欄（検索つきの一覧）、日付の欄。
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Picker, type Choice } from "@/components/pick";
import { cn } from "@/lib/utils";
import { tint } from "@/lib/tint";
import type { Color, Option, Person, Plan, Priority, Row, Team } from "./api";
import * as m from "./model";
import * as st from "./state";
import { status } from "../core/esri";
import { dayHalf } from "../ui/half-day";

// ---- 印 ---------------------------------------------------------------------------------------------------

const VAR: Record<Exclude<Color, "gray">, string> = { blue: "--s1", orange: "--s2", purple: "--s7", green: "--s6", red: "--s8", teal: "--s3", pink: "--s5" };
/** 選択肢の色（地と文字）。 */
export function colorStyle(color: Color): CSSProperties {
  return tint(color === "gray" ? "" : VAR[color] ?? "");
}
/** 濃い色 1 つ（縁・帯・点）。 */
export const colorOf = (color: Color): string => (color === "gray" || !(color in VAR) ? "var(--muted-foreground)" : `var(${VAR[color as Exclude<Color, "gray">]})`);

/** 色つきの札（状態・種類など）。 */
export function OptionBadge({ option, className }: { option: Pick<Option, "name" | "color">; className?: string }) {
  return <span className={cn("inline-block max-w-40 overflow-hidden rounded align-middle px-2 py-0.5 text-xs/4 font-semibold text-ellipsis whitespace-nowrap", className)} style={colorStyle(option.color)} title={option.name}>{option.name}</span>;
}
/** 状態の札（状態の ID）。 */
export function StateBadge({ id, className }: { id: string; className?: string }) {
  const o = st.optionOf(id);
  return <OptionBadge option={o ?? { name: "（不明の状態）", color: "gray" }} className={cn("ticketState", className)} />;
}

export const PRIORITY_COLOR: Record<Priority, string> = { URGENT: "var(--destructive)", HIGH: "var(--s2)", MIDDLE: "var(--s1)", LOW: "var(--muted-foreground)" };
/** 優先度（色の四角と名前）。 */
export function PriorityMark({ value, className }: { value: Priority; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap", value === "URGENT" && "font-semibold text-destructive", className)}>
      <span aria-hidden className="size-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: PRIORITY_COLOR[value] }} />{m.PRIORITY_WORD[value]}
    </span>
  );
}

const FACES = ["--s1", "--s6", "--s7", "--s8", "--primary"];
const faceOf = (user: string) => FACES[[...user].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % FACES.length];
/** 人（頭の 1 文字の丸。name で名前も）。空なら「なし」。 */
export function PersonMark({ user, name = false, none = "なし", className }: { user: string; name?: boolean; none?: string; className?: string }) {
  if (!user) return <span className={cn("text-muted-foreground", className)}>{none}</span>;
  const full = st.nameOf(user);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)} title={full === user ? user : `${full}（${user}）`}>
      <span aria-hidden={name} aria-label={name ? undefined : full} role={name ? undefined : "img"} className="grid size-5 shrink-0 place-items-center rounded-full text-[11px] leading-none font-bold text-primary-foreground" style={{ backgroundColor: `var(${faceOf(user)})` }}>{[...full][0]}</span>
      {name ? <span className="overflow-hidden text-ellipsis whitespace-nowrap">{full}</span> : null}
    </span>
  );
}

const TONE: Record<m.Tone, string> = { "": "", bad: "font-semibold text-destructive", warn: "font-semibold text-warning", good: "text-success", muted: "text-muted-foreground" };
/** 期限・目標（残り時間・超過）。 */
export function TargetText({ row, className }: { row: Row; className?: string }) {
  const t = m.targetOf(row, st.now.value);
  return <span className={cn("whitespace-nowrap", TONE[t.tone], className)} title={t.title || undefined}>{t.text}</span>;
}
/** 番号（押すと開く）。 */
export function TicketLink({ row, title = false, className }: { row: Row; title?: boolean; className?: string }) {
  return (
    <button type="button" title={row.title} className={cn("max-w-full overflow-hidden text-left text-ellipsis whitespace-nowrap text-primary hover:underline", row.stateClass === "DONE" && "opacity-70", className)} onClick={() => void st.openTicket(row.id)}>
      {row.no}{title ? ` ${row.title}` : ""}
    </button>
  );
}

// ---- 選ぶ欄 --------------------------------------------------------------------------------------------------

const NONE = (label: string): Choice => ({ value: "", label, show: <span className="text-muted-foreground">{label}</span> });

/** 人の候補（自分・そのプロジェクトの管理者を先に）。 */
export function personChoices(people: Person[], project = ""): Choice[] {
  const me = st.me();
  const lead = st.projectOf(project)?.managers ?? [];
  const rank = (p: Person) => (p.user === me ? 0 : lead.includes(p.user) ? 1 : 2);
  return [...people].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "ja")).map((p) => ({ value: p.user, label: p.name, words: p.user, show: <PersonMark user={p.user} name /> }));
}
export function PersonPick({ value, onChange, label = "担当", project, none = "なし", ...rest }: {
  value: string; onChange: (user: string) => void; label?: string; project?: string; none?: string; disabled?: boolean; className?: string; size?: "sm" | "default"; children?: ReactNode;
}) {
  value = st.userOf(value);
  const choices = [NONE(none), ...personChoices(st.people.value, project)];
  // 表から消えた人も、選んである値として出す
  if (value && !choices.some((c) => c.value === value)) choices.push({ value, label: value, show: <PersonMark user={value} name /> });
  return <Picker label={label} search choices={choices} value={[value]} none={none} onChange={([v]) => onChange(v)} {...rest} />;
}
export function PeoplePick({ value, onChange, label, project, ...rest }: {
  value: string[]; onChange: (users: string[]) => void; label: string; project?: string; disabled?: boolean; className?: string; size?: "sm" | "default"; children?: ReactNode;
}) {
  return <Picker label={label} search multi choices={personChoices(st.people.value, project)} value={value} onChange={onChange} {...rest} />;
}

export const optionChoice = (o: Option): Choice => ({ value: o.id, label: o.name, show: <OptionBadge option={o} /> });
/** プロジェクトの選択肢（状態・種類・部品）を 1 つ選ぶ。none があれば「なし」も。 */
export function OptionPick({ project, type, value, onChange, label, none, ids, ...rest }: {
  project: string; type: Option["type"]; value: string; onChange: (id: string) => void; label: string; none?: string;
  /** 出す選択肢を絞る（進める状態など）。 */
  ids?: string[]; disabled?: boolean; className?: string; size?: "sm" | "default"; children?: ReactNode;
}) {
  const list = m.optionsOf(st.home.value, project, type).filter((o) => !ids || ids.includes(o.id) || o.id === value);
  const now = st.optionOf(value);
  if (now && !list.includes(now)) list.push(now);
  return <Picker label={label} choices={[...(none ? [NONE(none)] : []), ...list.map(optionChoice)]} value={[value]} none={none ?? "選択"} onChange={([v]) => onChange(v)} {...rest} />;
}
export const priorityChoices: Choice[] = m.PRIORITIES.map((p) => ({ value: p, label: m.PRIORITY_WORD[p], show: <PriorityMark value={p} /> }));
export const planChoice = (p: Plan): Choice => ({ value: p.id, label: p.name });
/** スプリントかリリースを 1 つ選ぶ（終わったものは、選んであるときだけ）。 */
export function PlanPick({ project, type, value, onChange, label, ...rest }: {
  project: string; type: Plan["type"]; value: string; onChange: (id: string) => void; label: string; disabled?: boolean; className?: string; size?: "sm" | "default"; children?: ReactNode;
}) {
  const list = (st.home.value?.plans ?? []).filter((p) => p.project === project && p.type === type && (p.status !== "DONE" || p.id === value)).sort((a, b) => a.order - b.order);
  return <Picker label={label} choices={[NONE("なし"), ...list.map(planChoice)]} value={[value]} onChange={([v]) => onChange(v)} {...rest} />;
}
/** チームの候補（親のチームの下に並べ、名前の前に親を付ける）。 */
export function teamChoices(teams: Team[]): Choice[] {
  const by = new Map(teams.map((t) => [t.id, t]));
  const path = (t: Team): string => {
    const list = [t.name];
    const seen = new Set([t.id]);
    for (let p = by.get(t.parent); p && !seen.has(p.id); p = by.get(p.parent)) { seen.add(p.id); list.unshift(p.name); }
    return list.join(" ▸ ");
  };
  return teams.map((t) => ({ value: t.id, label: path(t) })).sort((a, b) => a.label.localeCompare(b.label, "ja"));
}

/** 期限が過去の日付のときの一言（保存は止めない）。 */
export function PastDue({ due }: { due: number | null | undefined }) {
  const now = st.now.value;
  return due && due < now ? <span role="note" className="text-xs text-warning">期限が過去の日付: {m.pastDay(due, now)}</span> : null;
}

/**
 * 日付の欄（end: その日の終わりの時刻にする）。消すと null。打ちかけのままなら、前の値を変えない。onChange の答えが null なら
 * （保存しなかった: saveTicket）、欄を前の値に戻す。
 */
export function DayInput({ value, onChange, end = false, label, className, disabled, id }: {
  value: number | null; onChange: (ms: number | null) => void | Promise<unknown>; end?: boolean; label: string; className?: string; disabled?: boolean; id?: string;
}) {
  const [text, setText] = useState(m.dayField(value));
  const [half, setHalf] = useState(false);
  const now = useRef(value);
  now.current = value;
  useEffect(() => { setText(m.dayField(value)); setHalf(false); }, [value]);
  const send = async (v: number | null) => { if ((await onChange(v)) === null) setText(m.dayField(now.current)); };
  const commit = (el: HTMLInputElement) => {
    setHalf(el.validity.badInput);
    if (el.validity.badInput) { status(dayHalf(label), "warn"); return; }
    const v = m.dayValue(text, end);
    if (v !== null || !text) { if (v !== value) void send(v); } else setText(m.dayField(value));
  };
  return <Input id={id} type="date" max="9999-12-31" aria-label={label} disabled={disabled} className={cn("w-36", className)} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={half || undefined} onBlur={(e) => commit(e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") commit(e.currentTarget); }} />;
}
