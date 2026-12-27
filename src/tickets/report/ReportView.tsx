// 「レポート」: 期間を選んで、残りの推移・報告と完了・目標の達成率・部品などごとの件数・スプリントの速さ・作業時間・同じエラー。計算は MIKAGE（report）。
import { useEffect, useMemo, useState } from "react";
import { signal } from "@preact/signals-react";
import { RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { InlineField, Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { ask, type Report } from "../api";
import { messageOf, plansNow } from "../more/base";
import { addDays, dayOf, endOfDay, lengthWord, shortDay } from "../more/days";
import { DayInput } from "../parts";
import { call, nameOf, now } from "../state";
import { plansOf } from "../plan/plans";
import { Burndown } from "./Burndown";
import { SheetTable, TicketChart } from "./TicketChart";
import { binsOf, byOption, flowOption, hoursOption, openOption, rateOf, topOf, unitOf, velocityOption } from "./charts";

const PERIODS: [string, string][] = [["14", "直近 14 日"], ["30", "直近 30 日"], ["90", "直近 90 日"], ["365", "直近 1 年"], ["custom", "期間を指定"]];
const AXES: [string, string][] = [["part", "部品"], ["kind", "種類"], ["priority", "優先度"], ["assignee", "担当"], ["state", "状態"], ["label", "ラベル"], ["project", "プロジェクト"]];
const period = signal("30");
const custom = signal<{ from: number | null; to: number | null }>({ from: null, to: null });
const axis = signal("part");

const n = (v: number) => v.toLocaleString("ja-JP");

export function ReportView({ project }: { project: string }) {
  const [got, setGot] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const [again, setAgain] = useState(0);
  const [byHours, setByHours] = useState(false);
  const today = dayOf(now.value);
  const range = period.value === "custom" ? custom.value : { from: addDays(today, 1 - Number(period.value)), to: endOfDay(today) };
  const ready = range.from !== null && range.to !== null && range.from <= range.to;
  useEffect(() => {
    if (!ready) return;
    let on = true;
    setBusy(true);
    call<Report>(ask("report", { project, from: range.from, to: range.to }))
      .then((v) => { if (on) { setGot(v); setWhy(""); } }, (e) => { if (on) setWhy(messageOf(e)); })
      .finally(() => { if (on) setBusy(false); });
    return () => { on = false; };
  }, [project, range.from, range.to, again]); // eslint-disable-line react-hooks/exhaustive-deps
  const unit = ready ? unitOf(range.from!, range.to!) : "day";
  const open = useMemo(() => openOption(got?.days ?? []), [got]);
  const bins = useMemo(() => binsOf(got?.days ?? [], unit), [got, unit]);
  const flow = useMemo(() => flowOption(bins, unit), [bins, unit]);
  const axes = AXES.filter(([k]) => k !== "project" || !project);
  const key = axes.some(([k]) => k === axis.value) ? axis.value : "part";
  const top = useMemo(() => topOf(got?.by[key] ?? []), [got, key]);
  const byChart = useMemo(() => byOption(top), [top]);
  const velocity = useMemo(() => velocityOption(got?.velocity ?? [], byHours), [got, byHours]);
  const people = useMemo(() => [...(got?.hours ?? [])].filter((x) => x.hours).sort((a, b) => b.hours - a.hours).map((x) => ({ name: nameOf(x.user), hours: x.hours })), [got]);
  const hours = useMemo(() => hoursOption(people), [people]);
  const sprint = plansOf(plansNow(), project, "SPRINT", false).find((p) => p.status === "ACTIVE");
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" id="ticketReport">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2" role="toolbar" aria-label="レポート">
        <InlineField label="期間">
          <NativeSelect size="sm" value={period.value} onChange={(e) => {
            if (e.target.value === "custom" && custom.peek().from === null) custom.value = { from: range.from, to: range.to };
            period.value = e.target.value;
          }}>{PERIODS.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}</NativeSelect>
        </InlineField>
        {period.value === "custom" ? (
          <span className="inline-flex items-center gap-1 text-xs"><DayInput label="期間の始め" value={custom.value.from} onChange={(from) => { custom.value = { ...custom.peek(), from }; }} />〜
            <DayInput label="期間の終わり" end value={custom.value.to} onChange={(to) => { custom.value = { ...custom.peek(), to }; }} /></span>
        ) : ready ? <Note>{shortDay(range.from!)} 〜 {shortDay(range.to!)}</Note> : null}
        {!ready ? <Note className="text-destructive">始めと終わりの日を指定</Note> : null}
        <span className="flex-1" />
        <Button variant="outline" size="sm" disabled={busy || !ready} onClick={() => setAgain(again + 1)}>{busy ? <Spinner /> : <RefreshCwIcon />}最新を取得</Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto bg-page p-3">
        {why ? <Notice tone="bad" className="mb-3">{why}</Notice> : null}
        {!got ? (why ? null : <Spinner className="mx-auto mt-10" />) : (
          <div className={cn("mx-auto flex max-w-[1500px] flex-col gap-3 transition-opacity", busy && "opacity-60")}>
            <Tiles r={got} />
            <div className="grid grid-cols-1 gap-3 min-[1100px]:grid-cols-2">
              <TicketChart title="未完了の推移" about="その日の終わりの件数" option={open} empty={got.days.length ? undefined : "この期間の記録なし"}
                sheet={{ columns: ["日", "未着手", "進行中", "未完了"], rows: got.days.map((d) => [shortDay(d.at), d.todo, d.doing, d.todo + d.doing]) }} />
              <TicketChart title="報告と完了" about={unit === "week" ? "週ごと" : "日ごと"} option={flow} empty={bins.some((b) => b.created || b.closed) ? undefined : "この期間の報告・完了なし"}
                sheet={{ columns: [unit === "week" ? "週の始まり" : "日", "報告", "完了"], rows: bins.map((b) => [shortDay(b.at), b.created, b.closed]) }} />
              <TicketChart title="内訳" about="今の未完了と、期間内に完了した件数" option={byChart} height={Math.max(160, top.length * 26 + 56)} empty={top.length ? undefined : "チケットなし"}
                sheet={{ columns: [AXES.find(([k]) => k === key)![1], "未完了", "期間内に完了"], rows: (got.by[key] ?? []).map((x) => [x.name, x.open, x.closed]) }}
                actions={<NativeSelect size="sm" aria-label="内訳の分け方" value={key} onChange={(e) => { axis.value = e.target.value; }}>{axes.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}ごと</NativeSelectOption>)}</NativeSelect>} />
              <div className="flex min-w-0 flex-col gap-3">
                {sprint ? <Burndown plan={sprint} bare={false} /> : null}
                <TicketChart title="スプリントごとの完了" about="終了したスプリント" option={velocity} height={190} empty={got.velocity.length ? undefined : "終了したスプリントなし"}
                  sheet={{ columns: ["スプリント", "完了（件）", "見積もり（時間）"], rows: got.velocity.map((v) => [v.name, v.done, v.hours]) }}
                  actions={got.velocity.length ? (
                    <ToggleGroup type="single" variant="outline" size="sm" value={byHours ? "hours" : "count"} aria-label="数えるもの" onValueChange={(v) => { if (v) setByHours(v === "hours"); }}>
                      <ToggleGroupItem value="count" className="h-6 px-2 text-xs">件数</ToggleGroupItem><ToggleGroupItem value="hours" className="h-6 px-2 text-xs">時間</ToggleGroupItem>
                    </ToggleGroup>
                  ) : null} />
              </div>
              <TicketChart title="作業時間" about="期間内に記録した時間" option={hours} height={Math.max(120, people.length * 28 + 30)} empty={people.length ? undefined : "作業時間の記録なし"}
                sheet={{ columns: ["人", "時間"], rows: people.map((x) => [x.name, Math.round(x.hours * 10) / 10]) }} />
              <section aria-label="同じエラーの多いもの" className="flex min-w-0 flex-col gap-1 rounded-lg border bg-background p-3">
                <div className="flex min-h-6 items-center gap-2"><h3 className="text-sm font-semibold">同じエラーの多いもの</h3><Note>「自分も同じ」の数の多い順</Note></div>
                {got.errors.length ? <SheetTable height={260} sheet={{ columns: ["エラーコード", "チケット", "自分も同じ"], rows: got.errors.map((e) => [e.code, e.tickets, e.same]) }} />
                  : <div className="flex h-[120px] items-center justify-center"><Note>エラーコード付きのチケットなし</Note></div>}
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Tiles({ r }: { r: Report }) {
  const [first, solve] = [rateOf(r.sla.response), rateOf(r.sla.resolve)];
  return (
    <div className="grid grid-cols-2 gap-3 min-[900px]:grid-cols-4 min-[1300px]:grid-cols-7">
      <Tile label="未完了" value={n(r.open)} note={`期限超過 ${n(r.overdue)} 件`} bad={r.overdue > 0} />
      <Tile label="報告" value={n(r.created)} note="期間内" />
      <Tile label="完了" value={n(r.closed)} note={r.closed >= r.created ? "報告と同じか、それ以上" : `報告より ${n(r.created - r.closed)} 件少ない`} />
      <Tile label="完了までの時間" value={lengthWord(r.leadHours.median)} note={r.leadHours.p90 === null ? "完了なし" : `中央値。9 割は ${lengthWord(r.leadHours.p90)} 以内`} />
      <Tile label="初動の目標" value={first === null ? "—" : `${first}%`} rate={first} note={first === null ? "目標の時間の設定なし" : `達成 ${n(r.sla.response.met)}・未達 ${n(r.sla.response.missed)}`} />
      <Tile label="解決の目標" value={solve === null ? "—" : `${solve}%`} rate={solve} note={solve === null ? "目標の時間の設定なし" : `達成 ${n(r.sla.resolve.met)}・未達 ${n(r.sla.resolve.missed)}`} />
      <Tile label="再び未完了に" value={n(r.reopened)} note="完了から戻した件数" />
    </div>
  );
}

function Tile({ label, value, note, bad, rate }: { label: string; value: string; note: string; bad?: boolean; rate?: number | null }) {
  return (
    <div role="group" aria-label={label} className="flex min-w-0 flex-col gap-0.5 rounded-lg border bg-background px-3 py-2.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-2xl font-semibold">{value}</span>
      {rate != null ? <span className="my-0.5 h-1.5 overflow-hidden rounded-full bg-primary/15"><span className="block h-full rounded-full bg-primary" style={{ width: `${rate}%` }} /></span> : null}
      <span className={cn("text-xs", bad ? "font-medium text-destructive" : "text-muted-foreground")}>{note}</span>
    </div>
  );
}
