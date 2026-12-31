// 「テンプレートから」の窓: 場面ごとの見出し・検索・パネルの並びの見取り図つきで、テンプレートを選んで作る（一覧と検索は templates-book.ts）。
// 使う表が設定ファイルにないテンプレートは選べない（理由を出す）。
import { useState } from "react";
import { SearchIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { tables } from "../ui/sql/state";
import { COLS } from "./model";
import { adoptShared } from "./shared-first";
import { readBook } from "./shared-book";
import { available, items } from "./shared-state";
import * as st from "./state";
import { Resolver, type Template, missing } from "./templates";
import { type PlanTone, ALL_TEMPLATES, planOf, searchTemplates } from "./templates-book";

const TONE: Record<PlanTone, string> = {
  number: "fill-slate-400/60 dark:fill-slate-400/50", chart: "fill-blue-500/45", map: "fill-emerald-500/45", list: "fill-slate-400/30", input: "fill-amber-500/50", view: "fill-violet-500/35",
};
const LEGEND: [PlanTone, string][] = [["map", "地図・画像"], ["chart", "グラフ・予定"], ["view", "カード・表示"], ["list", "一覧・詳細"], ["number", "数値"], ["input", "入力"]];

/** 見取り図（パネルの並び。上の細い帯は上の欄の条件・期間）。 */
function Plan({ t }: { t: Template }) {
  const plan = planOf(t);
  const [W, H, head] = [96, 60, plan.top ? 5 : 0];
  const [cw, rh] = [W / COLS, (H - head) / plan.rows];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="templatePlan h-15 w-24 shrink-0 rounded border bg-background" role="img" aria-label={`配置: ${plan.boxes.map((b) => b.title).join("・")}`}>
      {Array.from({ length: Math.min(plan.top, 5) }, (_, i) => <rect key={i} x={1.5 + i * 14} y={1.5} width={12} height={2.5} rx={1} className="fill-slate-400/60" />)}
      {plan.boxes.map((b, i) => (
        <rect key={i} x={b.x * cw + 1} y={head + b.y * rh + 1} width={Math.max(1, b.w * cw - 1.5)} height={Math.max(1, b.h * rh - 1.5)} rx={1.5} className={TONE[b.tone]} />
      ))}
    </svg>
  );
}

function Item({ t, why, onMake }: { t: Template; why: string; onMake: () => void }) {
  return (
    <button type="button" disabled={Boolean(why)} data-template={t.id} onClick={onMake}
      className="dashTemplate flex h-full w-full gap-3 rounded-lg border bg-card p-2.5 text-left shadow-xs transition-colors enabled:hover:border-primary/50 enabled:hover:bg-accent/40 disabled:opacity-60">
      <Plan t={t} />
      <span className="flex min-w-0 flex-col gap-1">
        <span className="font-semibold">{t.title}</span>
        <span className="text-xs text-muted-foreground">{t.description}</span>
        {why ? <span className="text-xs text-destructive">{why}</span> : null}
      </span>
    </button>
  );
}

export function TemplatesDialog() {
  return st.templatesOpen.value ? <Body /> : null;
}

function Body() {
  const [text, setText] = useState("");
  const r = new Resolver(tables.value.map((t) => ({ name: t.name, kind: t.kind, roles: t.roles, columns: t.columns })));
  const found = searchTemplates(text);
  const close = () => { st.templatesOpen.value = false; };
  const make = async (t: Template) => {
    close();
    // 使う表の列を確かめてから作る（ない列は問いに入れない）
    await st.learnColumns([...t.needs, ...(t.uses ?? [])]);
    // 撮像率などは、登録してあれば共通の指標で
    if (available.peek()) await readBook();
    st.createFrom(adoptShared(t.make(st.resolver()), items.peek()));
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>テンプレートから作る</DialogTitle>
          <DialogDescription>データ・パネル・期間の一式を作成（表と列の名前は設定ファイルから取得）。作成後は自由に変更して保存可能</DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <InputGroup className="h-8 w-72">
            <InputGroupAddon><SearchIcon /></InputGroupAddon>
            <InputGroupInput id="templateSearch" type="search" placeholder={`テンプレートを検索（${ALL_TEMPLATES.length} 個）`} aria-label="テンプレートの検索" autoFocus value={text} onChange={(e) => setText(e.target.value)} />
          </InputGroup>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-hidden>
            {LEGEND.map(([k, label]) => <span key={k} className="flex items-center gap-1"><svg viewBox="0 0 10 10" className="size-2.5"><rect width="10" height="10" rx="2" className={TONE[k]} /></svg>{label}</span>)}
          </div>
        </div>
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1" id="templateList">
          {found.map((g, i) => (
            <section key={g.group} data-template-group={g.group} className={cn(i > 0 && "mt-4")}>
              <h3 className="sticky top-0 z-10 flex items-baseline gap-2 bg-background py-1.5 text-sm font-semibold">
                {g.label}<span className="text-xs font-normal text-muted-foreground">{g.hint}</span>
              </h3>
              <ul className="grid gap-2 sm:grid-cols-2">
                {g.list.map((t) => <li key={t.id}><Item t={t} why={missing(t, r)} onMake={() => void make(t)} /></li>)}
              </ul>
            </section>
          ))}
          {found.length ? null : <Note className="py-6 text-center">「{text}」に該当するテンプレートなし</Note>}
        </div>
        <DialogFooter><Button variant="outline" onClick={close}>取消</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
