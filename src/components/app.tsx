// このツールの画面で何度も使う組み合わせ（shadcn/ui の部品の上に）。
// 新しい画面は、なるべくこれと src/components/ui の部品を並べるだけで作る（見た目を 1 から決めない）。
import { useEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { AlertCircleIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { shown } from "@/core/web-log";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

/** 左右の欄の 1 まとまり（小さな見出しと、その右のボタン）。 */
export function Section({ title, actions, children, className, headClassName, label }: {
  title?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; headClassName?: string; label?: string;
}) {
  return (
    <section aria-label={label ?? (typeof title === "string" ? title : undefined)} className={cn("border-b px-3 py-2.5 last:border-b-0", className)}>
      {title || actions ? (
        <div className={cn("mb-1.5 flex min-h-6 items-center gap-2", headClassName)}>
          {title ? <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3> : null}
          {actions ? <div className="ml-auto flex items-center gap-1">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * ラベルと入力の 1 行（ラベルは左に決まった幅。note は入力の下に小さく）。
 * as="label" は行全体を <label> にする（名前を押すと入力へ。中身が入力と選ぶ欄だけのとき）。title は行の説明。
 */
export function FieldRow({ label, children, note, className, labelWidth = "5.5rem", as = "div", title }: {
  label: ReactNode; children?: ReactNode; note?: ReactNode; className?: string; labelWidth?: string; as?: "div" | "label"; title?: string;
}) {
  const Row = as;
  return (
    <Row title={title} className={cn("grid items-center gap-x-2 gap-y-1 py-0.5", className)} style={{ gridTemplateColumns: `${labelWidth} minmax(0, 1fr)` }}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</div>
      {note ? <Note className="col-start-2">{note}</Note> : null}
    </Row>
  );
}

/** 横に並べる短いラベルと入力（ツールバーの「形 [棒 ▾]」など）。 */
export function InlineField({ label, children, className, title }: { label: ReactNode; children?: ReactNode; className?: string; title?: string }) {
  return (
    <label title={title} className={cn("inline-flex items-center gap-1.5 text-xs text-muted-foreground", className)}>
      <span className="whitespace-nowrap">{label}</span>
      {children}
    </label>
  );
}

/** 小さな灰色の説明。 */
export function Note({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("note text-xs text-muted-foreground", className)} {...props} />;
}

const TONE = {
  info: { icon: InfoIcon, cls: "border-primary/25 bg-accent text-accent-foreground" },
  warn: { icon: TriangleAlertIcon, cls: "border-warning/40 bg-warning/10 text-warning" },
  bad: { icon: AlertCircleIcon, cls: "border-destructive/40 bg-destructive/10 text-destructive" },
} as const;

/** 出ている所の名前（パネルか、ダイアログの題）。 */
function placeOf(el: HTMLElement): string {
  const at = el.closest("[data-panel], [role=dialog]");
  return at?.getAttribute("aria-label") ?? document.getElementById(at?.getAttribute("aria-labelledby") ?? "")?.textContent ?? "";
}

/** 赤い文がこれだけ出たままなら残す（ほかのデータを読み終わるまでの間だけ出て消えるものは残さない）。web-log.ts の WAIT_MS より短く。 */
const STAYS_MS = 1000;
/** 赤で出した文を、MIKAGE の監査ログに残す（core/web-log.ts。文が変わったとき）。 */
function useTold(on: boolean): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const told = useRef("");
  const timer = useRef(0);
  useEffect(() => {
    const text = on ? ref.current?.textContent ?? "" : "";
    if (text === told.current) return;
    told.current = text;
    clearTimeout(timer.current);
    if (text) timer.current = window.setTimeout(() => { if (ref.current) shown(text, placeOf(ref.current)); }, STAYS_MS);
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  return ref;
}

/** 読めなかった理由など（小さな赤い文）。 */
export function Problem({ className, ...props }: ComponentProps<"div">) {
  return <Note ref={useTold(true)} className={cn("text-destructive", className)} {...props} />;
}

/** 知らせの枠（info・warn・bad）。quiet: 組み立て・入力の直すところなど、監査ログに残さないもの。 */
export function Notice({ tone = "info", quiet, children, className }: { tone?: keyof typeof TONE; quiet?: boolean; children?: ReactNode; className?: string }) {
  const t = TONE[tone];
  const ref = useTold(tone === "bad" && !quiet);
  return (
    <Alert ref={ref} className={cn("box px-3 py-2", tone, t.cls, className)}>
      <t.icon />
      <AlertDescription className="text-current whitespace-pre-wrap">{children}</AlertDescription>
    </Alert>
  );
}

/** チェックボックスとその名前。 */
export function Check({ checked, onChange, children, title, className, disabled, label, id }: {
  checked: boolean; onChange: (v: boolean) => void; children?: ReactNode; title?: string; className?: string; disabled?: boolean; label?: string; id?: string;
}) {
  return (
    <label title={title} className={cn("check inline-flex cursor-pointer items-center gap-1.5 text-sm select-none has-[button:disabled]:cursor-default has-[button:disabled]:opacity-60", className)}>
      <Checkbox id={id} checked={checked} disabled={disabled} aria-label={label} onCheckedChange={(v) => onChange(v === true)} />
      {children}
    </label>
  );
}

/**
 * 入れ終えたとき（Enter・ほかへ移ったとき）に値を渡す入力。数や区切りの文字のように、打っている途中の値をまだ使わないとき。
 */
export function CommitInput({ value, onCommit, className, ...props }: Omit<ComponentProps<"input">, "value" | "onChange"> & {
  value: string | number; onCommit: (text: string) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => { if (text !== String(value)) onCommit(text); };
  return (
    <Input {...props} className={className} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") commit(); props.onKeyDown?.(e); }} />
  );
}

/** ボタンなどを横に並べる（折り返す）。 */
export function Bar({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("bar flex flex-wrap items-center gap-1.5", className)} {...props} />;
}

/** キーの名前。 */
export function Key({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-b-2 bg-muted px-1 font-mono text-[11px]">{children}</kbd>;
}
