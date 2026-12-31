// 「削除データの復元」（tsudo 2026-12-31「ソフトデリートだけ復元できればいい」。決まりは QGIS_SKYWATCH の docs/features/data-management.md）:
// 左に「削除」を押した 1 回ごとの行、右にその中身。選んで「復元する」。出るのは、消しても行が残るもの（観測記録・不可範囲・誤検出）だけ。
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ArchiveRestoreIcon, CircleCheckIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { InlineField, Note, Notice, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Line, Row, Type } from "./deleted-api";
import * as dm from "./deleted-model";
import * as d from "./deleted";
import * as m from "./model";
import * as st from "./state";

/** はじめに出す行の数（一覧・中身）。 */
const FIRST = 300;

export function DeletedPage() {
  return (
    <>
      <section aria-label="削除の一覧" className="flex w-[clamp(20rem,34vw,32rem)] shrink-0 flex-col border-r bg-background">
        <Head />
        <List />
      </section>
      <Pane />
    </>
  );
}

// ---- 左の一覧 --------------------------------------------------------------------------------------------------

/** 「人」の選択肢の値（すべて・不明・名前）。 */
const [ALL, UNKNOWN] = ["*", "?"];
function Head() {
  const who = d.who.value;
  return (
    <div className="flex flex-col gap-2 border-b px-3 py-2">
      <div className="relative">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
        <Input type="text" role="searchbox" aria-label="削除データの検索" placeholder="名前・分類・画像で検索" className="pl-8" value={d.text.value} onChange={(e) => { d.text.value = e.target.value; }}
          onKeyDown={(e) => { if (e.key === "Escape" && d.text.value) { e.stopPropagation(); d.text.value = ""; } }} />
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1.5">
        <InlineField label="期間">
          <NativeSelect aria-label="期間" size="sm" value={String(d.days.value)} onChange={(e) => { d.days.value = Number(e.target.value); }}>
            {dm.PERIODS.map(([n, label]) => <NativeSelectOption key={n} value={String(n)}>{label}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
        <InlineField label="種類">
          <NativeSelect aria-label="種類" size="sm" value={d.type.value} onChange={(e) => { d.type.value = e.target.value as Type | ""; }}>
            <NativeSelectOption value="">すべて</NativeSelectOption>
            {(Object.keys(dm.TYPE_WORD) as Type[]).map((t) => <NativeSelectOption key={t} value={t}>{dm.TYPE_WORD[t]}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
        <InlineField label="削除した人" className="min-w-0">
          <NativeSelect aria-label="削除した人" size="sm" value={who === null ? ALL : who || UNKNOWN} onChange={(e) => { const v = e.target.value; d.who.value = v === ALL ? null : v === UNKNOWN ? "" : v; }}>
            <NativeSelectOption value={ALL}>すべて</NativeSelectOption>
            {d.people.value.map((p) => <NativeSelectOption key={p.who} value={p.who || UNKNOWN}>{p.who || "不明"} {m.count(p.count)}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
      </div>
    </div>
  );
}

function List() {
  const [most, setMost] = useState(FIRST);
  const v = d.list.value.value;
  if (d.list.error.value) return <Problem className="p-4">一覧の取得に失敗: {d.list.error.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={d.list.now}>もう一度</Button></Problem>;
  if (!v) return <div className="p-6 text-center"><Spinner className="mx-auto" /></div>;
  const list = d.shown.value;
  const now = d.current.value;
  return (
    <div className={cn("min-h-0 flex-1 overflow-y-auto", d.list.busy.value && "opacity-60")} aria-busy={d.list.busy.value}>
      {v.over ? <Notice tone="warn" className="m-3">削除したデータ {m.count(v.total)} 件。一度に出せるのは {m.count(v.most)} 件まで。期間を短くする</Notice>
        : list.length ? <ul aria-label="削除">{list.slice(0, most).map((x) => <One key={dm.keyOf(x)} x={x} on={x === now} />)}</ul>
          : <Note className="p-6 text-center">{v.lines.length ? "当てはまる削除なし" : d.days.value ? "この期間の削除なし" : "削除したデータなし"}</Note>}
      {list.length > most ? <Button variant="ghost" size="sm" className="m-2" onClick={() => setMost(most + FIRST)}>ほか {m.count(list.length - most)} 件を表示</Button> : null}
      <Note className="px-3 py-2">
        出るのは観測記録・不可範囲・誤検出。撮像依頼やイベントなど、ほかのデータは削除すると復元できない
        {v.forGood.length ? <><br />削除すると完全に消える設定の保存先: {v.forGood.join("、")}</> : null}
      </Note>
    </div>
  );
}
function One({ x, on }: { x: Line; on: boolean }) {
  const about = dm.aboutOf(x);
  return (
    <li className={cn("deletedRow border-b hover:bg-accent/50", on && "bg-accent")}>
      <button type="button" aria-current={on || undefined} onClick={() => d.open(dm.keyOf(x))} className="flex w-full items-start gap-3 px-3 py-2 text-left text-sm focus-visible:-outline-offset-2">
        <span className="w-14 shrink-0 text-muted-foreground">{dm.TYPE_WORD[x.type]}</span>
        <span className="min-w-0 flex-1">
          <b className="font-semibold break-words">{dm.titleOf(x)}</b>
          {about ? <span className="block overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground" title={about}>{about}</span> : null}
          <span className="block text-xs text-muted-foreground">{m.when(x.at, Date.now())}　{dm.personOf(x) || "削除した人は不明"}</span>
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{m.count(dm.sizeOf(x))} 件</span>
      </button>
    </li>
  );
}

// ---- 右の欄 --------------------------------------------------------------------------------------------------

function Pane() {
  const x = d.current.value;
  const box = useRef<HTMLElement>(null);
  const key = x ? dm.keyOf(x) : "";
  useEffect(() => { if (box.current) box.current.scrollTop = 0; }, [key]);
  return (
    <section ref={box} aria-label="削除の内容" className="min-w-0 flex-1 overflow-y-auto bg-background">
      <div className="flex max-w-5xl flex-col gap-4 px-6 pt-4 pb-16">
        <Result />
        {x ? <Inside x={x} /> : d.result.value ? null : <Note className="py-6 text-sm">左の一覧から、復元する削除を選ぶ</Note>}
      </div>
    </section>
  );
}

/** 終わった復元。 */
function Result() {
  const r = d.result.value;
  if (!r) return null;
  return (
    <section aria-label="復元の結果" className="flex flex-col gap-2 rounded-md border px-4 py-3">
      {r.restored.length ? <h2 className="flex items-center gap-2 text-sm font-semibold"><CircleCheckIcon className="size-5 shrink-0 text-success" />{r.what} の {m.count(r.restored.length)} 件を復元した</h2> : <h2 className="text-sm font-semibold">{r.what} は復元していない</h2>}
      {r.problem ? <Notice tone="bad">途中で止まった: {r.problem}{"\n"}残りは、もう一度「復元する」を押すと続く</Notice> : null}
      {r.left.length ? (
        <>
          <p className="text-sm text-warning">復元しなかったもの {m.count(r.left.length)} 件</p>
          <ul className="max-h-60 overflow-y-auto rounded-md border text-sm">
            {r.left.map((l) => <li key={l.id} className="flex gap-3 border-b px-3 py-1.5 last:border-b-0"><span className="shrink-0">{l.name || l.id}</span><span className="min-w-0 break-words text-muted-foreground">{l.why}</span></li>)}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function Inside({ x }: { x: Line }) {
  const [most, setMost] = useState(FIRST);
  const key = dm.keyOf(x);
  useEffect(() => setMost(FIRST), [key]);
  const rows = d.rows.value;
  const picks = d.picks.value;
  const can = rows?.filter((r) => !r.why) ?? [];
  const n = can.filter((r) => picks.has(r.id)).length;
  const rest = dm.sizeOf(x) - dm.AT_ONCE;
  return (
    <>
      <div className="flex flex-col gap-1">
        <h2 className="text-lg break-words"><span className="text-base text-muted-foreground">{dm.TYPE_WORD[x.type]} </span><b className="font-semibold">{dm.titleOf(x)}</b></h2>
        <p className="text-sm text-muted-foreground">{dm.countWord(x)}　{m.when(x.at, Date.now())} に{dm.personOf(x) ? ` ${dm.personOf(x)} が削除` : "削除（した人は不明）"}</p>
      </div>
      {d.rowsError.value ? <Problem>中身の取得に失敗: {d.rowsError.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={d.rowsAgain}>もう一度</Button></Problem>
        : !rows ? <Spinner /> : !rows.length ? (d.result.value ? null : <Note>復元するものなし（ほかの人が先に復元した可能性。「更新」で取得し直す）</Note>) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Button id="btnRestore" disabled={!n || st.busy.value || d.rowsBusy.value} onClick={() => void d.restore()}>{st.busy.value ? <Spinner /> : <ArchiveRestoreIcon />}{n ? `${m.count(n)} 件を復元する` : "復元する"}</Button>
              <span className="text-sm text-muted-foreground">{can.length ? "削除する前の内容に戻る。確認待ち・差し戻しの記録は作業中になる" : "復元できるものなし"}</span>
            </div>
            {rest > 0 ? <Note>はじめの {m.count(dm.AT_ONCE)} 件。復元すると、残りの {m.count(rest)} 件が出る</Note> : null}
            <div className="overflow-x-auto">
              <table className="deletedRows w-full text-sm" aria-busy={d.rowsBusy.value}>
                <thead className="text-xs text-muted-foreground">
                  <tr className="border-b">
                    <th className="w-8 py-2 pr-2 text-left"><Checkbox aria-label="すべて選ぶ" disabled={!can.length} checked={n ? (n === can.length ? true : "indeterminate") : false} onCheckedChange={(on) => d.pickAll(on === true)} /></th>
                    {["対象", "内容", "画像と撮像日時", "記録者"].map((t) => <th key={t} className="px-2 py-2 text-left font-semibold whitespace-nowrap">{t}</th>)}
                  </tr>
                </thead>
                <tbody>{rows.slice(0, most).map((r) => <Gone key={r.id} r={r} on={picks.has(r.id)} />)}</tbody>
              </table>
            </div>
            {rows.length > most ? <Button variant="ghost" size="sm" className="self-start" onClick={() => setMost(most + FIRST)}>ほか {m.count(rows.length - most)} 件を表示</Button> : null}
          </>
        )}
    </>
  );
}
/** 名前の下の小さな字。 */
const Under = ({ children }: { children: ReactNode }) => <span className="block text-xs text-muted-foreground tabular-nums">{children}</span>;
function Gone({ r, on }: { r: Row; on: boolean }) {
  const id = `gone-${r.id}`;
  return (
    <>
      <tr className={cn("goneRow align-top", r.why ? "text-muted-foreground" : "border-b")}>
        <td className="py-2 pr-2"><Checkbox id={id} aria-label={`${r.name} ${r.imageName}`} disabled={Boolean(r.why)} checked={on && !r.why} onCheckedChange={(v) => d.pick(r.id, v === true)} /></td>
        <td className="min-w-32 px-2 py-2 break-words"><label htmlFor={id} className={r.why ? undefined : "cursor-pointer"}>{r.name}</label>{r.type === "record" ? <Under>{m.shown(r.kind)}</Under> : null}</td>
        <td className="min-w-16 px-2 py-2 break-words">{dm.saidIn(r)}</td>
        <td className="min-w-32 px-2 py-2 [overflow-wrap:anywhere]">{r.imageName}<Under>{m.when(r.time, Date.now())}</Under></td>
        <td className="px-2 py-2 whitespace-nowrap">{r.recorder}</td>
      </tr>
      {r.why ? <tr className="border-b"><td /><td colSpan={4} className="px-2 pb-2 text-xs text-warning">復元不可: {r.why}</td></tr> : null}
    </>
  );
}
