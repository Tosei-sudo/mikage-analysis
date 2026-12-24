// 同時の編集の画面: 「合わせて保存」の窓（両方を残す変更と、どちらかを選ぶ変更）、上の欄の「suzuki も編集中」、
// 先に保存された・取り込んだ変更の帯。決まりは merge.ts、動きは together.ts。
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { GitMergeIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Note, Notice } from "@/components/app";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { timeText } from "../core/zone";
import type { Answer } from "../ui/sql/state";
import { type Clash, type Side, clashWhy, clashWords, decide } from "./merge";
import type { Metric } from "./metrics";
import type { Panel, PanelKind } from "./model";
import * as st from "./state";
import * as to from "./together";

const when = (at: number | null | undefined): string => (at ? `（${timeText(at)}）` : "");

// ---- 上の欄と帯 --------------------------------------------------------------------------------------

/** ほかに編集中の人（編集の間だけ）。 */
export function EditingBadge() {
  const o = to.others.value;
  if (!o) return null;
  return (
    <Badge id="dashEditors" variant="outline" className="max-w-full shrink justify-start font-normal text-muted-foreground" title={["ほかに編集中", ...o.list.map((x) => `${x.mine ? "自分の別の画面" : x.user}（${timeText(x.since)} から）`)].join("\n")}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" /><span className="min-w-0 overflow-hidden text-ellipsis">{o.name}<span className="max-[1359px]:hidden">{o.rest}</span></span>
    </Badge>
  );
}

const BAR = "flex flex-wrap items-center gap-2 border-b border-primary/30 bg-primary/10 px-4 py-1.5 text-sm";

/** 編集中に先に保存された（削除された）ことと、取り込んだ変更。 */
export function TogetherBar() {
  const a = to.ahead.value;
  const t = to.taken.value;
  if (a) {
    return (
      <div className={cn("togetherBar", BAR)} role="status" data-screen-only>
        <GitMergeIcon className="size-4 text-primary" />
        {a.gone ? <span>{st.item.value?.draftOf ? "この確認用は編集中に公開された（か削除された）。保存すると、自分の変更を今の公開中に合わせて次の確認用に" : "このダッシュボードは編集中に削除済み。保存すると、別のダッシュボードとして残せる"}</span> : (
          <>
            <span>編集中に{to.lead(a.who)}{to.byWhom(a.who)}版 {a.revision} を保存{when(a.at)}。自分の変更は、保存のときに合わせる</span>
            <Button id="dashTakeIn" variant="outline" size="xs" disabled={Boolean(st.writing.value)} onClick={() => void to.takeIn()} title="相手の変更を今の編集に入れる（まだ保存しない）">取り込む</Button>
          </>
        )}
      </div>
    );
  }
  if (!t) return null;
  const shown = t.lines.slice(0, 3);
  return (
    <div className={cn("togetherBar", BAR)} role="status" data-screen-only>
      <GitMergeIcon className="size-4 text-primary" />
      <span className="min-w-0 flex-1" title={t.lines.join("\n")}>
        {to.whose(t.who)}版 {t.revision} から取り込み: {shown.join("、") || "変更なし"}{t.lines.length > shown.length ? ` ほか ${t.lines.length - shown.length} 件` : ""}
      </span>
      <Button variant="ghost" size="icon-xs" aria-label="取り込んだ変更の知らせを閉じる" onClick={() => { to.taken.value = null; }}><XIcon /></Button>
    </div>
  );
}

// ---- 窓 ---------------------------------------------------------------------------------------------

type Body = (p: Panel, a: Answer) => ReactNode;
/** 窓の中に小さく出せるパネル（ほかは言葉だけ: 地図・入力などは大きさや動きが要る）。 */
const PREVIEW = new Set<PanelKind>(["number", "gauge", "table", "list", "details", "chart", "cross", "text"]);
const EMPTY: Answer = { columns: [], rows: [], cut: false, at: 0 };

/** それぞれのパネルを今のデータで。 */
function Preview({ p, metrics, body }: { p: Panel; metrics: Metric[]; body: Body }) {
  const [got, setGot] = useState<Answer | string | null>(null);
  useEffect(() => {
    let on = true;
    setGot(null);
    (p.text.trim() ? st.tryPanel(p, metrics) : Promise.resolve(EMPTY)).then((a) => { if (on) setGot(a); }, (e: Error) => { if (on) setGot(e.message); });
    return () => { on = false; };
  }, [p, metrics]);
  return (
    <div className="mergePreview flex h-36 min-h-0 flex-col overflow-hidden rounded-md border bg-card p-2" inert>
      {got === null ? <Spinner className="m-auto" /> : typeof got === "string" ? <Note className="m-auto line-clamp-4 text-center">見本なし（{got}）</Note>
        : got === EMPTY || got.rows.length ? body(p, got) : <Note className="m-auto">データなし</Note>}
    </div>
  );
}

/** 片方のもの（押して選ぶ）。 */
function Choice({ c, side, who, metrics, body }: { c: Clash; side: Side; who: string; metrics: Metric[]; body: Body }) {
  const id = useId();
  const value = c[side];
  // 見本のパネルは、出しているパネルと別の id で（グラフの選択・書き出しと混ざらないように）
  const p = useMemo(() => (c.at === "panels" && value && PREVIEW.has((value as Panel).kind) ? { ...(value as Panel), id: `${c.id}@${side}`, compare: undefined } as Panel : null), [c, side, value]);
  const words = clashWords(c, side);
  // 題は、違うときだけ（見出しと同じなら言わない）
  const title = c.at === "panels" && value && (c.mine as Panel | undefined)?.title !== (c.theirs as Panel | undefined)?.title ? `${(value as Panel).title || "（題なし）"}・` : "";
  return (
    <label htmlFor={id} className="mergeChoice flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border p-3 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5">
      <span className="flex min-w-0 items-center gap-2 text-sm">
        <RadioGroupItem id={id} value={side} />
        <span className="shrink-0 font-medium">{side === "mine" ? "自分の" : to.whose(who)}もの</span>
        {c.at === "panels" ? <span className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{title}{words}</span> : null}
      </span>
      {p ? <Preview p={p} metrics={metrics} body={body} /> : null}
      {c.at !== "panels" && words ? <span className={cn("max-h-36 overflow-auto text-sm break-words whitespace-pre-wrap", (c.at === "data" || c.at === "metrics") && "font-mono text-xs")}>{words}</span> : null}
    </label>
  );
}

const Heading = ({ children, n }: { children: ReactNode; n: number }) => <h3 className="flex items-baseline gap-2 text-sm font-semibold">{children}<span className="font-normal text-muted-foreground tabular-nums">{n}</span></h3>;

/** ほかの人が先に保存したダッシュボードに、自分の変更を合わせる窓（選ぶところがあるときだけ開く）。 */
export function MergeDialog({ body }: { body: Body }) {
  const j = to.joining.value;
  const over = useMemo(() => (j ? decide(j.merged, j.picks).over : ""), [j]);
  if (!j) return null;
  const { merged: m, who, theirs } = j;
  const save = j.how === "save";
  const busy = Boolean(st.writing.value);
  const metrics = m.raw.layout.metrics ?? [];
  const kept = (["mine", "theirs"] as const).flatMap((side) => m.kept[side].map((text) => ({ side, text })));
  return (
    <Dialog open onOpenChange={(v) => { if (!v) to.back(); }}>
      <DialogContent id="dashMerge" className="flex max-h-[90vh] flex-col sm:max-w-3xl" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}>
        <DialogHeader>
          <DialogTitle>{to.whose(who)}変更{save ? "と合わせて保存" : "を取り込む"}</DialogTitle>
          <DialogDescription>編集中に{to.lead(who)}{to.byWhom(who)}版 {theirs.revision} を保存{when(theirs.updated)}</DialogDescription>
        </DialogHeader>
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-auto px-1">
          {j.note ? <Notice tone="warn">{j.note}</Notice> : null}
          {over ? <Notice quiet tone="bad">{over}。編集に戻って減らすか、自分の版を別のダッシュボードとして保存</Notice> : null}
          {kept.length ? (
            <section className="flex flex-col gap-1.5" aria-label="両方を残す変更">
              <Heading n={kept.length}>両方を残す変更</Heading>
              <ul className="mergeKept grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {kept.map(({ side, text }) => (
                  <li key={side + text} className="flex min-w-0 items-baseline gap-2">
                    <Badge variant={side === "mine" ? "secondary" : "outline"} className="block max-w-28 overflow-hidden font-normal text-ellipsis">{side === "mine" ? "自分" : who}</Badge>
                    <span className="min-w-0 break-words">{text}</span>
                  </li>
                ))}
              </ul>
              {m.moved.length ? <Note>両方で動かした{m.moved.slice(0, 5).join("・")}{m.moved.length > 5 ? ` ほか ${m.moved.length - 5} 枚` : ""}は、自分の位置・大きさに</Note> : null}
            </section>
          ) : null}
          {m.clashes.length ? (
            <section className="flex flex-col gap-3" aria-label="どちらかを選ぶ変更">
              <Heading n={m.clashes.length}>どちらかを選ぶ変更</Heading>
              {m.clashes.map((c) => (
                <div key={c.key} className="mergeClash flex flex-col gap-1.5" data-clash={c.key}>
                  <div className="text-sm">{c.name}<span className="text-muted-foreground">（{clashWhy(c)}）</span></div>
                  <RadioGroup aria-label={c.name} disabled={busy} value={j.picks[c.key] ?? "mine"} onValueChange={(v) => to.pick(c.key, v as Side)} className="grid gap-3 sm:grid-cols-2">
                    <Choice c={c} side="mine" who={who} metrics={metrics} body={body} />
                    <Choice c={c} side="theirs" who={who} metrics={metrics} body={body} />
                  </RadioGroup>
                </div>
              ))}
            </section>
          ) : null}
        </div>
        <DialogFooter className="items-center">
          {save ? <Button id="mergeApart" variant="ghost" size="sm" className="sm:mr-auto" disabled={busy} onClick={() => void to.apart()}>自分の版を別のダッシュボードとして保存</Button> : null}
          <Button variant="outline" size="sm" disabled={busy} onClick={to.back}>編集に戻る</Button>
          <Button id="mergeSave" size="sm" disabled={busy || Boolean(over)} onClick={() => void to.finish()}>{busy ? <Spinner /> : null}{save ? "合わせて保存" : "取り込む"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
