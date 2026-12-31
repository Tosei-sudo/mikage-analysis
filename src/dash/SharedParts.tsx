// 共通の指標を、ダッシュボードの中で使うところの部品: 値の選択・「共通」の印と ⓘ・「共通の指標…」の窓・置き換えの知らせ。
import { useMemo, useState } from "react";
import { InfoIcon, SearchIcon, SigmaIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { dayText } from "../core/zone";
import { cellText } from "../sql/csv";
import { type Metric, metricsFor } from "./metrics";
import { type DataDef, KIND_LABEL, MEASURES, type Measure, type Panel } from "./model";
import { type SharedItem, isNews, sharedIn, usable } from "./shared";
import * as ss from "./shared-state";
import * as st from "./state";
import { fmtDigits } from "./values";

/** 指標の値（単位つき。なしは「—」）。 */
export const metricText = (v: SqlValue | undefined, x: { digits: number | null; unit: string }): string =>
  (v === null || v === undefined ? "—" : `${typeof v === "number" ? fmtDigits(v, x.digits) : cellText(v)}${x.unit ? (x.unit === "%" ? "%" : ` ${x.unit}`) : ""}`);
/** 「12/23」。 */
export const monthDay = (at: number | null): string => { const [, m, d] = at ? dayText(at).split("-") : []; return m ? `${Number(m)}/${Number(d)}` : ""; };

export const SharedBadge = ({ className, title = "全ダッシュボードで同じ定義（共通の指標）" }: { className?: string; title?: string }) => (
  <Badge variant="outline" title={title} className={cn("sharedBadge h-4.5 shrink-0 border-primary/30 bg-accent px-1.5 text-[11px] text-accent-foreground", className)}>共通</Badge>
);

/** 「元のデータ」が共通のデータのとき: 印と、SQL を変えるところ。 */
export function DataBadge({ d }: { d: DataDef | undefined }) {
  return d?.shared ? <span className="inline-flex items-center gap-1.5"><SharedBadge title="全ダッシュボードで同じ SQL（共通のデータ）" /><Note>SQL は「共通の指標」の画面で変更</Note></span> : null;
}

/** 値の選択: 共通の指標・このダッシュボードだけの指標・集計。まだ入れていない共通の指標は、選んだときに入れる。 */
export function MeasureSelect({ data, metric, measure, plain = false, label, className, onChange }: {
  data: string; metric: string | undefined; measure: Measure; plain?: boolean; label: string; className?: string; onChange: (v: { metric?: string; measure: Measure }) => void;
}) {
  const metrics = plain ? [] : metricsFor(st.layout.value.metrics ?? [], data);
  const more = plain ? [] : ss.offeredFor(data);
  const words = (x: { name: string; unit: string }) => `${x.name}${x.unit ? `（${x.unit}）` : ""}`;
  const [common, own] = [metrics.filter((m) => m.shared), metrics.filter((m) => !m.shared)];
  const measures = MEASURES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>);
  const missing = metric && !plain && !metrics.some((m) => m.name === metric);
  return (
    <NativeSelect size="sm" className={className} value={metric && !plain ? `指標:${metric}` : measure} aria-label={label} onChange={(e) => {
      const v = e.target.value;
      if (v.startsWith("共通:")) {
        const got = ss.take(v.slice(3));
        if (got) onChange({ metric: got.metric, measure: "count" });
      } else onChange(v.startsWith("指標:") ? { metric: v.slice(3), measure: "count" } : { measure: v as Measure });
    }}>
      {common.length || more.length ? (
        <NativeSelectOptGroup label="共通の指標">
          {common.map((m) => <NativeSelectOption key={m.name} value={`指標:${m.name}`}>{words(m)}</NativeSelectOption>)}
          {more.map((x) => <NativeSelectOption key={x.id} value={`共通:${x.id}`}>{words(x)}</NativeSelectOption>)}
        </NativeSelectOptGroup>
      ) : null}
      {own.length || missing ? (
        <NativeSelectOptGroup label="このダッシュボードのみの指標">
          {own.map((m) => <NativeSelectOption key={m.name} value={`指標:${m.name}`}>{words(m)}</NativeSelectOption>)}
          {missing ? <NativeSelectOption value={`指標:${metric}`}>{metric}（なし）</NativeSelectOption> : null}
        </NativeSelectOptGroup>
      ) : null}
      {metrics.length || more.length || missing ? <NativeSelectOptGroup label="集計">{measures}</NativeSelectOptGroup> : measures}
    </NativeSelect>
  );
}

// ---- パネルの題の横 --------------------------------------------------------------------------------------

/** 使っている共通の指標（なければ空 = 印を出さない）。 */
export const sharedOn = (p: Panel): Metric[] => sharedIn(p, st.layout.value.metrics);

/** 題の横の「共通」と ⓘ（定義・最後の変更とその理由・パネルの説明）。 */
export function SharedMark({ p, metrics }: { p: Panel; metrics: Metric[] }) {
  const list = metrics.map((m) => ({ m, x: ss.itemOf(m.shared!.id), d: ss.itemOf(st.layout.value.data.find((d) => d.name === m.data)?.shared?.id) }));
  const news = list.some(({ x, d }) => isNews(x) || isNews(d));
  const name = p.title || KIND_LABEL[p.kind];
  return (
    <span className="sharedMark inline-flex shrink-0 items-center" onPointerDown={(e) => e.stopPropagation()}>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="xs" className="panelInfo h-6 gap-1 px-1 text-muted-foreground" aria-label={`「${name}」の共通の指標${news ? "（最近、定義に変更あり）" : ""}`}>
            <SharedBadge />
            {news ? <span className="sharedNews size-1.5 rounded-full bg-amber-500" title="直近 30 日に定義の変更あり" /> : null}
            <InfoIcon />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="sharedInfo flex w-88 flex-col gap-3 text-sm">
          {list.map(({ m, x, d }) => <About key={m.name} p={p} m={m} x={x} d={d} />)}
          {p.note?.trim() ? <div className="border-t pt-2 whitespace-pre-wrap">{p.note}</div> : null}
        </PopoverContent>
      </Popover>
    </span>
  );
}

function About({ p, m, x, d }: { p: Panel; m: Metric; x: SharedItem | undefined; d: SharedItem | undefined }) {
  const around = useMemo(() => (x && isNews(x) ? ss.valuesAround(p, m, x) : null), [p, m, x]);
  return (
    <section className="flex flex-col gap-1.5" aria-label={`共通の指標「${m.name}」`}>
      <div><b>{m.name}</b> <span className="text-xs text-muted-foreground">共通の指標・版 {m.shared!.revision}{x?.retired ? "・廃止" : ""}</span></div>
      {m.note ? <div className="whitespace-pre-wrap">{m.note}</div> : null}
      {x && isNews(x) ? (
        <Changed at={x.changed!.at} user={x.changed!.user} what="定義を変更" reason={x.changed!.reason}
          more={around ? `この期間の全体では ${metricText(around[0], m)} → ${metricText(around[1], m)}` : ""} />
      ) : null}
      {d && isNews(d) ? <Changed at={d.changed!.at} user={d.changed!.user} what={`元のデータ「${d.name}」を変更`} reason={d.changed!.reason} /> : null}
      <Button variant="link" size="xs" className="h-auto self-start p-0" onClick={() => void ss.openPage(m.shared!.id, st.readOnly.peek() ? "form" : "history")}>式と変更履歴を表示</Button>
    </section>
  );
}

const Changed = ({ at, user, what, reason, more = "" }: { at: number | null; user: string; what: string; reason: string; more?: string }) => (
  <div className="sharedChange rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 dark:border-amber-500/40 dark:bg-amber-500/10">
    <b>{monthDay(at)} に{what}</b>（{user}）: {reason}{more ? `。${more}` : ""}
  </div>
);

/** 定義を読めないとき: 控えで計算していることを出す。 */
export function SharedNotice() {
  const why = ss.stale.value;
  if (!why) return null;
  return <Notice tone="warn" className="mx-4 mt-2">共通の指標の現在の定義の取得に失敗したため、最後に取得した定義で計算（{why}）</Notice>;
}

// ---- 「パネルを追加」の「共通の指標…」 -----------------------------------------------------------------------

export function SharedPickDialog() {
  return ss.pickOpen.value ? <Pick /> : null;
}

function Pick() {
  const [text, setText] = useState("");
  const close = () => { ss.pickOpen.value = false; };
  const all = usable(ss.items.value, "metric");
  const hit = all.filter((x) => `${x.name}\n${x.note}`.toLowerCase().includes(text.trim().toLowerCase()));
  const groups = usable(ss.items.value, "data").map((d) => ({ d, list: hit.filter((x) => x.source === d.id) })).filter((g) => g.list.length);
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>共通の指標のパネルを追加</DialogTitle>
          <DialogDescription>元のデータも同時に追加。グラフ・表などへの変更は、次の「パネルの編集」で可能</DialogDescription>
        </DialogHeader>
        <InputGroup className="h-8">
          <InputGroupAddon><SearchIcon /></InputGroupAddon>
          <InputGroupInput type="search" placeholder="名前・説明で検索" aria-label="共通の指標の検索" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
        </InputGroup>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
          {groups.map(({ d, list }) => (
            <section key={d.id} className="flex flex-col gap-1">
              <h3 className="text-xs font-semibold text-muted-foreground">{d.name}</h3>
              {list.map((x) => (
                <button key={x.id} type="button" data-metric={x.name} onClick={() => ss.addPanel(x.id)}
                  className="sharedPick flex items-start gap-2 rounded-md border bg-card px-2.5 py-2 text-left hover:border-primary/50 hover:bg-accent/40">
                  <SigmaIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1"><b className="text-sm">{x.name}</b>{x.note ? <span className="block text-xs text-muted-foreground">{x.note}</span> : null}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{x.unit}</span>
                </button>
              ))}
            </section>
          ))}
          {ss.loadError.value ? <Notice tone="bad">{ss.loadError.value}</Notice> : null}
          {!groups.length && !ss.loadError.value ? <Note className="py-6 text-center">{all.length ? `「${text}」に該当する共通の指標なし` : "共通の指標なし。ダッシュボードの一覧の「共通の指標」で登録可能（担当「管理者」）"}</Note> : null}
        </div>
        <DialogFooter><Button variant="outline" onClick={close}>取消</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
