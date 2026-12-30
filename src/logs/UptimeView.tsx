// ログ分析の「稼働状況」（tsudo 2026-12-30「3 段階とも作る」）: 確かめる PC が 5 分おきに残した、ArcGIS・画像の取り込み・定期処理・軌道と予報の状態。
// 左に対象と直前 24 時間の帯、下に最近の出来事、右に選んだもの。書くのは「知らせを止める」だけ（uptime-state.ts）。
import { Fragment, useState, type ReactNode } from "react";
import { BellIcon, BellOffIcon, ChevronDownIcon, ScrollTextIcon, TicketIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Note, Notice, Section } from "@/components/app";
import { cn } from "@/lib/utils";
import { timeText } from "../core/zone";
import { ticketsOn } from "../ui/graph/state";
import * as st from "./state";
import * as up from "./uptime-state";
import { LEVEL_WORD, bandText, counts, lasted, logPeriod, ongoingOf, parts, sinceWord, spanWord, ticketHash, toldLines, toldWord, when, type Board, type Incident, type IncidentLevel, type Item, type Level } from "./uptime";

const TONE: Record<IncidentLevel, string> = {
  stop: "bg-destructive/15 text-destructive", note: "bg-warning/20 text-warning", ok: "bg-success/15 text-success",
  none: "bg-muted text-muted-foreground", work: "bg-primary/10 text-primary",
};
const BAND: Record<Level, string> = { stop: "bg-destructive", note: "bg-warning", ok: "bg-success/45", none: "bg-muted-foreground/30" };
const TH = "h-7 whitespace-nowrap border-b bg-muted px-2 text-left font-semibold";
const TD = "h-8 border-b border-border/60 px-2 py-1";

const Mark = ({ level }: { level: IncidentLevel }) => <span className={cn("inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap", TONE[level])}>{LEVEL_WORD[level]}</span>;
/** 行を選べる表の行の決まり。 */
const pickable = (id: string, on: boolean) => ({
  "aria-selected": on, tabIndex: 0, onClick: () => { up.picked.value = id; },
  onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); up.picked.value = id; } },
  className: cn("cursor-pointer outline-none hover:bg-muted/60 focus-visible:bg-muted", on && "bg-accent hover:bg-accent"),
});

export function UptimeView() {
  const b = up.board.value;
  const shown = up.shown.value;
  const id = shown ? ("item" in shown ? shown.item.id : shown.incident.id) : "";
  return (
    <>
      <Said b={b} />
      {b && b.at !== null ? (
        <div className="flex min-h-0 flex-1">
          <div className="min-h-0 min-w-0 flex-1 overflow-auto px-3 py-2.5">
            <Counts b={b} />
            <Items b={b} id={id} />
            <Incidents b={b} id={id} />
          </div>
          <aside className="w-[22rem] shrink-0 overflow-auto border-l bg-background min-[1400px]:w-[26rem]" aria-label="選んだもの">
            {shown ? "item" in shown ? <ItemPane item={shown.item} b={b} /> : <IncidentPane incident={shown.incident} b={b} />
              : <Section title="選んだもの"><Note>左の行を選ぶと、分かったこと・影響・確かめることを表示</Note></Section>}
          </aside>
        </div>
      ) : null}
    </>
  );
}

/** 上の欄の「最後の確認」（間隔は、確かめる PC のタスクの実際の間隔）。 */
export function LastLook() {
  const b = up.board.value;
  if (!b || b.at === null) return null;
  return <span className={cn("text-xs text-muted-foreground", b.old && "font-semibold text-warning")} title={`確かめた PC: ${b.pc}`}>最後の確認 {timeText(b.at).slice(5)}{b.minutes ? `（${b.minutes} 分おき）` : ""}</span>;
}

/** 「知らせを止める ▾」（止めている間は「知らせを再開」）。 */
export function MuteButton() {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const b = up.board.value;
  if (!b || b.at === null) return null;
  if (b.mute) return <Button variant="outline" size="sm" disabled={up.busy.value} onClick={() => void up.unmute()}><BellIcon />知らせを再開</Button>;
  const stop = async (span: string) => {
    if (await up.mute(span, title)) { setOpen(false); setTitle(""); }
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button variant="outline" size="sm"><BellOffIcon />知らせを止める<ChevronDownIcon /></Button></PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3" aria-label="知らせを止める">
        <Note className="mb-2">サービスの再公開などの前に。この間に止まったものはメールしない。確認と記録は続け、期限を過ぎても止まったままなら知らせる</Note>
        <Input className="mb-2 h-8 text-xs" maxLength={60} placeholder="作業の内容（省略可）" aria-label="作業の内容" value={title} onChange={(e) => setTitle(e.target.value)} />
        <div className="flex gap-1.5">
          {up.SPANS.map(([v, label]) => <Button key={v} variant="outline" size="sm" className="flex-1" disabled={up.busy.value} onClick={() => void stop(v)}>{label}</Button>)}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Said({ b }: { b: Board | null }) {
  const said: ReactNode[] = [];
  const problem = st.startError.value || up.problem.value;
  if (problem) said.push(<Notice key="problem" tone="warn" className="py-1.5 text-xs">{problem}</Notice>);
  if (b && b.at === null) said.push(<Notice key="none" className="py-1.5 text-xs">まだ確認の記録なし。1 台の PC のタスク スケジューラに scheduled_watch.py を登録すると、ここに状態が出る（ヘルプの「ログ分析」）</Notice>);
  if (b?.old && b.at !== null) said.push(<Notice key="old" tone="warn" className="py-1.5 text-xs">最後の確認から {lasted(b.now - b.at)}。確かめる PC（{b.pc}）か、そのタスクが止まっている。下は最後の確認のときの状態</Notice>);
  if (b?.mute) said.push(<Notice key="mute" className="py-1.5 text-xs">知らせは {when(b.mute.until, b.now)} まで停止中（{[b.mute.by, b.mute.title].filter(Boolean).join("・")}）。確認と記録は続行</Notice>);
  if (b && b.at !== null && !b.mail) said.push(<Notice key="mail" className="py-1.5 text-xs">メールの設定（設定ファイルの notices.mail）がないため、止まってもメールは届かない。記録はこの画面だけ</Notice>);
  return said.length ? <div className="flex flex-col gap-1.5 border-b px-3 py-1.5">{said}</div> : up.busy.value && !b ? <Note className="px-3 py-2">読み取り中…</Note> : null;
}

function Counts({ b }: { b: Board }) {
  const n = counts(b);
  return (
    <div className="mb-2 flex items-center gap-4" role="status" aria-label="状態ごとの数">
      {(["stop", "note", "ok", "none"] as const).filter((l) => l !== "none" || n.none).map((l) => <span key={l} className="inline-flex items-center gap-1.5"><Mark level={l} /><b className="text-base font-semibold tabular-nums">{n[l]}</b></span>)}
    </div>
  );
}

function Items({ b, id }: { b: Board; id: string }) {
  return (
    <section aria-label="対象ごとの状態">
      <div className="overflow-hidden rounded-md border bg-surface">
        <table className="w-full table-fixed border-collapse text-xs">
          <colgroup><col style={{ width: "5rem" }} /><col style={{ width: "28%" }} /><col /><col style={{ width: "30%" }} /></colgroup>
          <thead><tr><th className={TH}>状態</th><th className={TH}>対象</th><th className={TH}>今の値</th><th className={TH}><span className="flex justify-between"><span>24 時間前</span><span>今</span></span></th></tr></thead>
          <tbody>
            {b.groups.filter((g) => g.items.length).map((g) => (
              <Fragment key={g.key}>
                <tr><th colSpan={4} scope="rowgroup" className="h-7 border-b bg-muted/50 px-2 text-left font-semibold text-muted-foreground">{g.label}</th></tr>
                {g.items.map((i) => (
                  <tr key={i.id} data-level={i.level} {...pickable(i.id, i.id === id)}>
                    <td className={TD}><Mark level={i.level} /></td>
                    <td className={cn(TD, "font-medium break-words")}>{i.name}</td>
                    <td className={cn(TD, "break-words")}>{i.value}{i.waiting ? <span className="block text-warning">{i.waiting}</span> : null}</td>
                    <td className={TD}><Band item={i} now={b.now} /></td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Band({ item, now }: { item: Item; now: number }) {
  return (
    <div role="img" aria-label={bandText(item, now)} className="relative h-3.5 overflow-hidden rounded-[2px] bg-muted">
      {parts(item, now).map((p) => (
        // 短い停止も見えるように、幅は 2px から
        <span key={p.left} title={p.text} className={cn("absolute inset-y-0", BAND[p.level], p.level === "stop" && "z-[1]")} style={{ left: `${p.left}%`, width: `${p.width}%`, minWidth: p.level === "stop" || p.level === "note" ? 2 : undefined }} />
      ))}
    </div>
  );
}

function Incidents({ b, id }: { b: Board; id: string }) {
  return (
    <section aria-label="最近の出来事" className="mt-4">
      <h3 className="mb-1 text-xs font-semibold">最近の出来事（7 日）</h3>
      {b.incidents.length ? (
        <div className="overflow-hidden rounded-md border bg-surface">
          <table className="w-full table-fixed border-collapse text-xs">
            <colgroup><col style={{ width: "5rem" }} /><col style={{ width: "7rem" }} /><col /><col style={{ width: "12.5rem" }} /><col style={{ width: "7.5rem" }} /></colgroup>
            <thead><tr>{["状態", "始まり", "内容", "続いた時間", "知らせ"].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
            <tbody>
              {b.incidents.map((i) => (
                <tr key={i.id} data-level={i.level} {...pickable(i.id, i.id === id)}>
                  <td className={TD}><Mark level={i.level} /></td>
                  <td className={cn(TD, "tabular-nums")}>{timeText(i.from).slice(5)}</td>
                  <td className={cn(TD, "break-words")}>{i.title}</td>
                  <td className={cn(TD, "tabular-nums")}>{spanWord(i, b.now)}</td>
                  <td className={cn(TD, "text-muted-foreground")}>
                    {toldWord(i, b)}
                    {i.ticket ? <div className="tabular-nums">{ticketsOn.value ? <a href={ticketHash(i.ticket)} title="このチケットを開く" className="text-primary hover:underline" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{i.ticket}</a> : i.ticket}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Note>この 7 日に停止・注意なし</Note>}
    </section>
  );
}

const Words = ({ title, text }: { title: string; text: string }) => (text ? <Section title={title}><p className="text-xs leading-relaxed break-words whitespace-pre-wrap">{text}</p></Section> : null);

function Head({ level, title, since }: { level: IncidentLevel; title: string; since: string }) {
  return (
    <div className="border-b px-3 py-2.5">
      <Mark level={level} />
      <h3 className="mt-1.5 text-sm font-semibold break-words">{title}</h3>
      <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{since}</p>
    </div>
  );
}

function ItemPane({ item, b }: { item: Item; b: Board }) {
  const incident = ongoingOf(b, item);
  const bad = item.level === "stop" || item.level === "note";
  return (
    <>
      <Head level={item.level} title={item.name} since={sinceWord(item.since, null, b.now)} />
      {bad ? null : <Words title="今の値" text={item.value} />}
      <Words title="分かったこと" text={bad ? item.why : ""} />
      <Words title="影響" text={bad ? item.affects : ""} />
      <Words title="確かめること" text={bad ? item.hints : ""} />
      <Words title="最後のログ" text={item.log} />
      {incident ? <Told incident={incident} b={b} /> : null}
      {item.place ? <Words title="場所" text={item.place} /> : null}
    </>
  );
}

function IncidentPane({ incident: i, b }: { incident: Incident; b: Board }) {
  const names = i.targets.map((t) => t.name);
  return (
    <>
      <Head level={i.level} title={i.title} since={sinceWord(i.from, i.to, b.now)} />
      <Words title="分かったこと" text={i.why} />
      <Words title="影響" text={i.affects} />
      <Words title="確かめること" text={i.to === null ? i.hints : ""} />
      <Words title={`対象（${names.length} 件）`} text={names.length > 1 ? names.join("\n") : ""} />
      <Words title="登録した人" text={i.by ?? ""} />
      <Told incident={i} b={b} />
      <Words title="出来事の ID" text={i.id} />
    </>
  );
}

/** 知らせと、同じ時間の監査ログ・ArcGIS Server のログへ。 */
function Told({ incident: i, b }: { incident: Incident; b: Board }) {
  return (
    <Section title="知らせ">
      <ul className="text-xs leading-relaxed">{toldLines(i, b).map((t) => <li key={t}>{t}</li>)}</ul>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="outline" size="sm" title="「失敗の原因」を、この出来事の時間で開く" onClick={() => st.showLogs(logPeriod(i.from, i.to, b.now))}><ScrollTextIcon />この時間のログ</Button>
        {i.ticket && ticketsOn.value ? <Button asChild variant="outline" size="sm" title={`${i.ticket} を「チケット」の画面で開く`}><a href={ticketHash(i.ticket)}><TicketIcon />チケットを開く</a></Button> : null}
      </div>
    </Section>
  );
}
