// 表示の部品「分担の状況」（A10）の本体（決まりは assignments.ts）。パネルのデータ（分担の表。ほかのパネルの選択で
// 絞り込む）を人ごと・画像ごとにまとめる。人・画像を押すとその行を選び、ほかのパネルを絞る。記録の数は観測記録の
// データがあれば（なければ編集中に足すボタン）。見るだけ（分担を変えるのは入力の部品「判読済み・分担」）。
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import * as sql from "../../ui/sql/state";
import { referenced } from "../../sql/text";
import * as st from "../state";
import { followDatas } from "../follow";
import { targetData } from "../mikage-views";
import {
  DONE, DONE_DAYS, HOLD, HOLD_HOURS, type RecordCount, type WorkRow, ageText, countSql, countsOf, longHold, obsCols, workCols,
  workCounts, workImages, workOpts, workPeople, workRows,
} from "../assignments";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";

const OBS = "TBL_OBSERVATION";
const TABLE = "TBL_ASSIGNMENT";

function Status({ x, now, hold, wall }: { x: WorkRow; now: number; hold: number; wall: boolean }) {
  const long = longHold(x, now, { hold, doneDays: 0, by: "people" });
  const tone = x.status === HOLD ? (long ? "bg-destructive text-white" : "bg-amber-500 text-white") : x.status === DONE ? "bg-muted text-muted-foreground" : "bg-sky-600 text-white";
  return (
    <span className={`workState shrink-0 rounded px-1.5 py-px whitespace-nowrap ${tone} ${wall ? "text-sm" : "text-[11px]"}`} data-state={x.status} data-long={long ? "1" : undefined}>
      {x.status}{x.since !== null ? ` ${ageText(now - x.since)}` : ""}
    </span>
  );
}

export function AssignmentsView({ p, r, opts, wall }: ViewProps) {
  const o = workOpts(opts);
  const [by, setBy] = useState(o.by);
  useEffect(() => setBy(o.by), [o.by]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  const tables = sql.tables.value;
  const defs = st.layout.value.data;
  const results = st.dataResults.value;
  const editing = st.editing.value;
  const a = r?.answer;
  const def = defs.find((d) => d.name === p.data);
  const table = tables.find((t) => t.kind === TABLE && def && referenced(def.text, [t.name]).length) ?? tables.find((t) => t.kind === TABLE);
  const wc = useMemo(() => workCols(a?.columns ?? [], table?.roles), [a?.columns, table]);
  const rows = useMemo(() => (a ? workRows(a.columns, a.rows, wc) : []), [a, wc]);

  // 記録の数: 観測記録を読むデータがあれば、分担のデータと突き合わせる（読めていなければ数えない）
  const obs = useMemo(() => followDatas(defs, tables, st.dataColumns).find((d) => d.kind === OBS), [defs, tables, results]);
  const obsTable = tables.find((t) => t.kind === OBS);
  const counts = useMemo((): Map<string, RecordCount> | null => {
    if (!obs || !p.data || !a) return null;
    const text = countSql(p.data, wc, obs.name, obsCols(st.dataColumns(obs.name), obsTable?.roles));
    if (!text) return null;
    try {
      const c = st.tryLocal(text);
      return countsOf(c.columns, c.rows);
    } catch {
      return null;
    }
  }, [obs, p.data, a, wc, obsTable, results]);

  const mine = st.selections.value.find((x) => x.panel === p.id);
  const picked = mine && mine.dims.length === 1 ? { column: mine.dims[0], keys: new Set(mine.tuples.map((t) => String(t[0]))) } : null;
  const isPicked = (column: string, key: string) => picked?.column === column && picked.keys.has(key);
  // もう一度押すと外す（名前の書き方がいくつかある人は、そのすべてで 1 つ）
  const choose = (column: string, keys: string[], label: string, add: boolean) => {
    if (!column || !keys.length) return;
    if (add) st.selectKeys(p, column, keys, label, true);
    else if (picked?.column === column && picked.keys.size === keys.length && keys.every((k) => picked.keys.has(k))) st.clearSelection(p.id);
    else st.selectExactly(p, column, keys, label);
  };

  if (!p.data) return <Note className="m-auto text-center">{table ? "対象のデータなし（「編集…」で分担のデータを選択）" : "設定ファイルに分担の表なし（管理者に連絡: assignments）"}</Note>;
  if (r?.state === "error") return <Notice tone="bad">{r.error}</Notice>;
  if (!a) return <div className="m-auto"><Spinner /></div>;
  if (!wc.image || !wc.who) return <Note className="m-auto">分担の列（画像 ID・担当者）なし。データが分担の表を参照しているか確認</Note>;
  const c = workCounts(rows, now, o);
  const people = workPeople(rows, now, o, counts);
  const images = workImages(rows, now, counts);
  const big = wall ? "text-base" : "text-sm";
  const chip = (state: string, label: string, n: number, tone: string) => (
    <span key={state} data-state={state} className={`rounded px-2 py-0.5 font-medium ${n ? tone : "bg-muted text-muted-foreground"} ${wall ? "text-base" : "text-xs"}`}>{label} {n.toLocaleString("ja-JP")}</span>
  );
  return (
    <div className="workPart flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <div className="workCounts flex flex-wrap items-center gap-1.5">
        {chip("working", "作業中", c.working, "bg-sky-600 text-white")}
        {chip("hold", "保留", c.held, "bg-amber-500 text-white")}
        {c.longHeld ? chip("long", `${o.hold < 48 ? `${o.hold} 時間` : `${o.hold / 24} 日`}以上の保留`, c.longHeld, "bg-destructive text-white") : null}
        {chip("done", `完了（${o.doneDays} 日）`, c.done, "bg-emerald-600 text-white")}
        <Note>作業中・保留 {c.people.toLocaleString("ja-JP")} 人</Note>
        <ToggleGroup type="single" size="sm" variant="outline" className="ml-auto" value={by} onValueChange={(v) => { if (v) setBy(v as typeof by); }} aria-label="まとめ方">
          <ToggleGroupItem value="people" className="h-6 px-2 text-xs">人ごと</ToggleGroupItem>
          <ToggleGroupItem value="images" className="h-6 px-2 text-xs">画像ごと</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {by === "people" ? (
          people.length ? people.map((x) => (
            <div key={x.who} className={`workPerson mb-1.5 rounded border px-2 py-1 ${x.names.some((n) => isPicked(wc.who, n)) ? "border-primary bg-primary/5" : ""}`} data-who={x.who}>
              <button type="button" className={`flex w-full items-center gap-2 text-left ${big}`} title="押すとこの担当者の分担を選択し、他のパネルを絞り込み（Ctrl で追加）"
                onClick={(e) => choose(wc.who, x.names, `担当 ${x.who}`, e.ctrlKey || e.metaKey)}>
                <span className="min-w-0 overflow-hidden font-medium text-ellipsis whitespace-nowrap">{x.who}</span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                  作業中 {x.working}・保留 {x.held}・完了 {x.done}{x.records !== null ? `・記録 ${x.records.toLocaleString("ja-JP")}` : ""}
                </span>
              </button>
              {x.items.length ? (
                <ul className="mt-1 flex flex-col gap-0.5">
                  {x.items.map((it) => (
                    <li key={`${it.image}\n${it.who}`}>
                      <button type="button" className={`workImage flex w-full items-center gap-2 rounded px-1 text-left text-xs hover:bg-muted ${isPicked(wc.image, it.image) ? "bg-primary/10" : ""}`}
                        title={`押すとこの画像を選択（${it.image}）`} onClick={(e) => choose(wc.image, [it.image], it.label, e.ctrlKey || e.metaKey)}>
                        <Status x={it} now={now} hold={o.hold} wall={wall} />
                        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{it.label}</span>
                        {counts ? <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">記録 {(counts.get(`${it.image}\n${it.who.trim().toLowerCase()}`)?.mine ?? 0).toLocaleString("ja-JP")}</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )) : <Note className="py-4 text-center">作業中・保留の分担なし</Note>
        ) : (
          images.length ? (
            <table className="w-full text-xs">
              <tbody>
                {images.map((x) => (
                  <tr key={x.image} className={`workImageRow cursor-pointer border-b hover:bg-muted ${isPicked(wc.image, x.image) ? "bg-primary/10" : ""}`} data-image={x.image}
                    title={`押すとこの画像を選択（${x.image}）`} onClick={(e) => choose(wc.image, [x.image], x.label, e.ctrlKey || e.metaKey)}>
                    <td className={`w-1/2 max-w-0 overflow-hidden py-1 pr-2 text-ellipsis whitespace-nowrap ${wall ? "text-sm" : ""}`}>{x.label}</td>
                    <td className="py-1">
                      <div className="flex flex-wrap gap-1">
                        {x.holders.map((h) => (
                          <span key={h.who} className="inline-flex items-center gap-1"><span>{h.who || "（名前なし）"}</span><Status x={h} now={now} hold={o.hold} wall={wall} /></span>
                        ))}
                      </div>
                    </td>
                    <td className="w-16 py-1 text-right text-muted-foreground tabular-nums">{x.records !== null ? `記録 ${x.records.toLocaleString("ja-JP")}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <Note className="py-4 text-center">作業中・保留の画像なし</Note>
        )}
      </div>
      {!counts ? (
        obsTable && !obs && editing ? (
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" size="xs" onClick={() => targetData({ word: "観測記録", kind: OBS, role: "id", guesses: ["OBS_ID"], most: 1 })}>記録数も表示</Button>
            <Note>観測記録のデータを追加（担当にした後の記録を集計）</Note>
          </div>
        ) : obsTable && !obs ? <Note className="shrink-0 text-[11px]">観測記録のデータを追加すると記録数も表示（編集で追加）</Note> : null
      ) : null}
    </div>
  );
}

/** 見え方: 保留が長いとみなす時間・完了を数える日数・はじめのまとめ方。 */
export function AssignmentsFields({ opts, setOpts }: ViewFieldsProps) {
  const o = workOpts(opts);
  const set = (next: Partial<typeof o>) => {
    const v = { ...o, ...next };
    setOpts({ ...(v.hold !== 48 ? { hold: v.hold } : {}), ...(v.doneDays !== 7 ? { doneDays: v.doneDays } : {}), ...(v.by !== "people" ? { by: v.by } : {}) });
  };
  const row = (label: string, el: ReactNode) => (
    <div className="flex items-center gap-2"><span className="w-[7rem] shrink-0 text-muted-foreground">{label}</span>{el}</div>
  );
  return (
    <div className="flex flex-col gap-1 py-1 text-sm">
      {row("長い保留", (
        <NativeSelect size="sm" value={String(o.hold)} aria-label="保留が長いとみなす時間" onChange={(e) => set({ hold: Number(e.target.value) })}>
          {HOLD_HOURS.map((h) => <NativeSelectOption key={h} value={String(h)}>{h < 48 ? `${h} 時間` : `${h / 24} 日`}以上</NativeSelectOption>)}
        </NativeSelect>
      ))}
      {row("完了の集計", (
        <NativeSelect size="sm" value={String(o.doneDays)} aria-label="完了を集計する日数" onChange={(e) => set({ doneDays: Number(e.target.value) })}>
          {DONE_DAYS.map((d) => <NativeSelectOption key={d} value={String(d)}>直近 {d} 日</NativeSelectOption>)}
        </NativeSelect>
      ))}
      {row("初期の表示方法", (
        <NativeSelect size="sm" value={o.by} aria-label="初期のまとめ方" onChange={(e) => set({ by: e.target.value === "images" ? "images" : "people" })}>
          <NativeSelectOption value="people">人ごと</NativeSelectOption>
          <NativeSelectOption value="images">画像ごと</NativeSelectOption>
        </NativeSelect>
      ))}
    </div>
  );
}
