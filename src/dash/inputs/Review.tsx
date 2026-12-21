// 入力「画像の評価」: 対象の画像を地名ごとに 可・一部・不可（可視率・理由・メモ）で評価して保存（MIKAGE の観測記録の「評価…」と同じ。
// 地名の切り出し・不可範囲からの案・保存は MIKAGE: mikage/input/review/form・save）。
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Bar, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { status } from "../../core/esri.js";
import { type InputProps, imageItems, useAct, when } from "./common";
import { type Rated, afterSave, changed, pickVisible, pressRating, toSave, unrated } from "./ratings";

interface Row extends Rated {
  whole: boolean;
  records: number;
  by: string;
  at: number | null;
}
interface Form {
  image: { id: string; name: string; time: number | null; satellite: string; catalog: string; found: boolean };
  rows: Row[];
  notes: string[];
  canSave: boolean;
}
interface Saved extends Form {
  ok: boolean;
  summary: string;
  problems: string[];
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function ReviewInput({ p, state, wall, targets, call }: InputProps) {
  const ratings = strs(state.ratings);
  const steps = Array.isArray(state.steps) ? (state.steps as number[]) : [];
  const colors = (state.colors ?? {}) as Record<string, string>;
  const reasons = strs(state.reasons);
  const image = imageItems(p, targets)[0];
  const [form, setForm] = useState<Form | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [said, setSaid] = useState("");
  const [problems, setProblems] = useState<string[]>([]);
  const act = useAct();
  const key = image ? JSON.stringify(image) : "";
  /** 今の対象（保存の答えが届いたとき、もう別の画像を選んでいれば画面に出さない）。 */
  const now = useRef(key);
  now.current = key;
  const load = () => {
    if (!image) return;
    setSaid("");
    setProblems([]);
    void act.read(() => call<Form>("form", { image }), (f) => {
      setForm(f);
      setRows(f.rows);
    });
  };
  useEffect(load, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!image) return null;
  if (!form || form.image.id !== image.id) return act.error ? <Notice tone="bad">{act.error}</Notice> : <div className="flex h-full"><Spinner className="m-auto" /></div>;
  const before = new Map(form.rows.map((r) => [r.key, r]));
  const pending = toSave(rows, form.rows).length;
  const left = unrated(rows);
  const canSave = form.canSave && !wall;
  const change = (k: string, next: (r: Row) => Row) => setRows(rows.map((r) => (r.key === k ? next(r) : r)));
  const put = (k: string, patch: Partial<Row>) => change(k, (r) => ({ ...r, ...patch }));
  const save = () => void act.run(async () => {
    const v = await call<Saved>("save", { image, rows: rows.map((r) => ({ key: r.key, rating: r.rating, visible: r.visible, reasons: r.reasons, note: r.note })) });
    status(`画像の評価を保存（${v.image.name}）`);
    if (now.current !== key) return;
    setForm({ ...v, canSave: v.canSave ?? form.canSave });
    setRows(afterSave(v.rows, rows));
    setProblems(v.problems ?? []);
    setSaid(v.summary ? `保存: ${v.summary}` : "保存");
  });
  return (
    <div className="reviewInput flex flex-col gap-1.5 text-sm">
      <div className="text-xs text-muted-foreground">
        {[form.image.satellite, when(form.image.time), form.image.found ? "" : "画像カタログになし"].filter(Boolean).join("・")}
        {form.notes.length ? `　${form.notes.join("。")}` : ""}
      </div>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="text-left text-muted-foreground">
            <th className="py-1 font-normal">地名</th><th className="font-normal">評価</th><th className="font-normal">可視率</th><th className="font-normal">理由・メモ</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} data-key={r.key} className={cn("reviewRow border-t align-top", changed(r, before.get(r.key)) && "bg-amber-50 dark:bg-amber-950/30")}>
              <td className="py-1 pr-1">
                <div className={cn(r.whole && "font-semibold")}>{r.name}</div>
                <div className="text-[11px] text-muted-foreground">
                  {[r.records ? `記録 ${r.records} 件` : "", r.saved ? `保存済み ${r.by} ${when(r.at)}` : r.draft ? "案（不可範囲から）" : ""].filter(Boolean).join("・")}
                </div>
              </td>
              <td className="py-1 pr-1 whitespace-nowrap">
                {ratings.map((k) => (
                  <Button key={k} size="xs" variant={r.rating === k && !r.draft ? "default" : "outline"} className={cn("mr-0.5 rating", r.draft && r.rating === k && "draftRating border-2 border-dotted italic")} disabled={!canSave} aria-pressed={r.rating === k}
                    title={r.draft && r.rating === k ? "不可範囲からの案（保存するまでは案）" : undefined}
                    style={r.rating === k && !r.draft ? { background: colors[k], borderColor: colors[k] } : { color: colors[k], ...(r.rating === k ? { borderColor: colors[k] } : {}) }}
                    onClick={() => change(r.key, (x) => pressRating(x, k))}>{k}</Button>
                ))}
              </td>
              <td className="py-1 pr-1">
                <NativeSelect size="sm" className="w-20" value={r.visible === null ? "" : String(r.visible)} disabled={!canSave} aria-label={`${r.name}の可視率`}
                  onChange={(e) => change(r.key, (x) => pickVisible(x, e.target.value === "" ? null : Number(e.target.value)))}>
                  <NativeSelectOption value="">—</NativeSelectOption>
                  {steps.map((s) => <NativeSelectOption key={s} value={String(s)}>{s}%</NativeSelectOption>)}
                </NativeSelect>
              </td>
              <td className="py-1">
                <div className="flex flex-wrap gap-0.5">
                  {[...reasons, ...r.reasons.filter((x) => !reasons.includes(x))].map((x) => {
                    const on = r.reasons.includes(x);
                    return (
                      <Button key={x} size="xs" variant={on ? "secondary" : "ghost"} className={cn("reason h-5 px-1.5", on ? "" : "text-muted-foreground")} disabled={!canSave} aria-pressed={on}
                        onClick={() => put(r.key, { reasons: on ? r.reasons.filter((y) => y !== x) : [...r.reasons, x] })}>{x}</Button>
                    );
                  })}
                </div>
                <Input className="mt-0.5 h-6 text-xs" value={r.note} placeholder="メモ" disabled={!canSave} aria-label={`${r.name}のメモ`} onChange={(e) => put(r.key, { note: e.target.value })} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {act.error ? <Notice tone="bad">{act.error}</Notice> : null}
      {problems.length ? <Notice tone="warn">{problems.join("。")}</Notice> : null}
      {left.length && canSave ? <Notice tone="warn">評価のない行は保存しない（{left.map((r) => r.name).join("・")}）。評価を選んでから保存</Notice> : null}
      <Bar className="sticky bottom-0 bg-background py-1">
        <Button size="sm" className="saveReview" disabled={!canSave || !pending || act.busy} onClick={save}>{act.busy ? <Spinner /> : null}保存</Button>
        <Button size="sm" variant="outline" disabled={act.busy} onClick={load}>最新を取得</Button>
        <Note>{!form.canSave ? "担当の機能外のため表示だけ" : pending ? `保存する行 ${pending}` : said}</Note>
      </Bar>
    </div>
  );
}
