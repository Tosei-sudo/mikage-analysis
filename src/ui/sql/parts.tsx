// SQL・SPARQL・地図の画面で共通の小さな部品（左の一覧の見出しと行、例のボタン、文字だけのボタン、グラフの線と文字の見た目）。
import type { ComponentProps, ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/app";
import type { DateMinus } from "../../sql/dates";

/** 問いの色分けの見た目（words.ts・sparql-words.ts の kind ごと。入力欄と履歴の一覧で同じ）。 */
export const TOKEN: Record<string, string> = {
  kw: "font-semibold text-primary",
  fn: "text-(--s7)",
  str: "text-(--s6)",
  num: "text-(--s2)",
  comment: "italic text-muted-foreground",
  param: "font-semibold text-(--s5)",
  tbl: "font-semibold text-(--s3)",
  qid: "text-foreground",
};

/** 左の一覧の入れ物（SQL・SPARQL で同じ）。 */
export function NavBox({ children }: { children: ReactNode }) {
  return <nav className="sqlNav min-h-0 flex-1 overflow-auto pb-6">{children}</nav>;
}

/** 左の一覧の小さな見出し。 */
export function NavHead({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn("px-3 pt-3 pb-1 text-xs font-semibold text-muted-foreground", className)}>{children}</h3>;
}

/** 文字だけのボタン（表・列の名前、ノートの項目など）。 */
export function LinkButton({ className, ...props }: ComponentProps<"button">) {
  return <button type="button" className={cn("link min-w-0 rounded-sm text-left hover:text-primary hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-60 disabled:hover:no-underline", className)} {...props} />;
}

/** 開け閉めの ▸。 */
export function Twist({ open, onClick, title }: { open: boolean; onClick: () => void; title?: string }) {
  return (
    <Button variant="ghost" size="icon-xs" className="twist shrink-0 text-muted-foreground" aria-expanded={open} title={title} onClick={onClick}>
      <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
    </Button>
  );
}

/** ドラッグしている表の名前の種類。 */
export const DRAG_TABLE = "application/x-mikage-table";

/**
 * 一覧の 1 行: ▸（開く）・名前（押すと入れる）・右の印・下の小さな説明・開いた中身。
 * onToggle を省くと ▸ の場所は空ける（名前の頭をそろえる）。
 */
export function NavItem({ name, title, onName, open = false, onToggle, toggleTitle, flag, sub, children, drag }: {
  name: ReactNode; title?: string; onName: () => void; open?: boolean; onToggle?: () => void; toggleTitle?: string;
  flag?: ReactNode; sub?: ReactNode; children?: ReactNode;
  /** 表の名前（ドラッグで「組み立て」の図と、入力欄に置ける）。 */
  drag?: string;
}) {
  return (
    <div className={cn("tbl border-b border-border/50 px-2 py-1", open && "open bg-muted/60", drag && "cursor-grab active:cursor-grabbing")} draggable={Boolean(drag)}
      onDragStart={drag ? (e) => { e.dataTransfer.setData(DRAG_TABLE, drag); e.dataTransfer.setData("text/plain", drag); e.dataTransfer.effectAllowed = "copy"; } : undefined}>
      <div className="flex items-center gap-1">
        {onToggle ? <Twist open={open} onClick={onToggle} title={toggleTitle} /> : <span className="w-6 shrink-0" />}
        <LinkButton className="name overflow-hidden text-ellipsis whitespace-nowrap font-mono text-xs" title={title} onClick={onName}>{name}</LinkButton>
        {flag}
      </div>
      {sub ? <div className="sub pl-7 text-xs text-muted-foreground">{sub}</div> : null}
      {open && children ? <div className="cols flex flex-col gap-1.5 pt-1.5 pb-1 pl-7 text-xs">{children}</div> : null}
    </div>
  );
}

/** 一覧の右の小さな印（「条件」など）。 */
export function Flag({ children, title }: { children: ReactNode; title?: string }) {
  return <span className="flag ml-auto shrink-0 rounded bg-accent px-1 text-[11px] text-primary" title={title}>{children}</span>;
}

/** 左の「例」の 1 つ。 */
export function ExampleButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="example mx-2 h-auto min-h-7 w-[calc(100%-1rem)] justify-start py-1 text-left font-normal whitespace-normal" onClick={onClick}>
      {children}
    </Button>
  );
}

/** 列の名前の並び（押すと入れる）。 */
export function ColumnList({ items }: { items: { name: string; note?: string; onClick: () => void }[] }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {items.map((c) => (
        <li key={c.name} className="flex min-w-0 items-baseline gap-1.5">
          <LinkButton className="overflow-hidden text-ellipsis whitespace-nowrap font-mono" onClick={c.onClick}>{c.name}</LinkButton>
          {c.note ? <small className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{c.note}</small> : null}
        </li>
      ))}
    </ul>
  );
}

/** かんたん集計の入れ物（表で集計・つながりで数える で同じ）。 */
export const BUILDER = "builder flex max-h-[336px] flex-col gap-2 overflow-auto rounded-md border bg-surface p-2.5 text-sm";
/** かんたん集計の 1 行。 */
export const BUILDER_ROW = "row flex flex-wrap items-center gap-x-2 gap-y-1.5";
/** できた SQL・SPARQL。 */
export const PREVIEW = "preview m-0 rounded-md bg-muted px-2 py-1.5 font-mono text-xs whitespace-pre-wrap";

/**
 * グラフ（SVG）の線と文字の見た目。PNG に書き出すときは計算した見た目を写すので、クラスで決めてよい。
 * hit・brush・cross は書き出さない印（export/figure.ts）、mark・dot・dim はテストの印。
 */
export const CHART = {
  box: "chartBox relative flex-1 min-h-[220px] overflow-hidden rounded-md border bg-surface p-1 select-none [&_svg]:block",
  grid: "grid stroke-border opacity-60",
  axis: "axis stroke-muted-foreground",
  tick: "tick fill-muted-foreground text-[11px]",
  cat: "cat fill-foreground text-[11px]",
  mark: "mark cursor-pointer hover:brightness-110",
  dim: "dim opacity-30",
  line: "line fill-none stroke-2 [stroke-linejoin:round]",
  dot: "dot cursor-pointer stroke-surface stroke-2 hover:brightness-110",
  hit: "hit fill-transparent cursor-crosshair",
  brush: "brush pointer-events-none fill-accent stroke-primary opacity-60 [stroke-dasharray:3_2]",
  cross: "cross pointer-events-none stroke-muted-foreground",
  guide: "guide stroke-muted-foreground opacity-70 [stroke-dasharray:3_3]",
  envelope: "envelope fill-muted-foreground/20 stroke-none",
  legend: "legend flex flex-wrap gap-x-3 gap-y-1 px-1.5 py-0.5 text-xs",
  swatch: "inline-block size-2.5 rounded-[3px] align-[-1px]",
  note: "absolute right-2 bottom-1",
  tip: "chartTip pointer-events-none absolute z-[4] rounded-md border bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md",
} as const;

/** 日時の列どうしの引き算の注意（日時は文字のため年の差になる）と、DAYS_BETWEEN に直すボタン。 */
export function DateMinusNotice({ found, fixLabel = "日数の差に直して実行", onFix }: { found: DateMinus[]; fixLabel?: string; onFix?: () => void }) {
  if (!found.length) return null;
  return (
    <Notice tone="warn" className="dateMinus">
      {`日時の列どうしの引き算（${found.map((f) => f.text).join("、")}）は文字の引き算のため、日数ではなく年の差（多くは 0）。日数は DAYS_BETWEEN(始め, 終わり)、時間は HOURS_BETWEEN、分は MINUTES_BETWEEN`}
      {onFix ? <> <Button variant="outline" size="xs" className="ml-1 align-middle" onClick={onFix}>{fixLabel}</Button></> : null}
    </Notice>
  );
}
