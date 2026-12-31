// 条件のパネル: 一覧から選ぶ（選ぶ欄・ボタン・チェック）・数の範囲（つまみ・入力）・日付の範囲（今日・直近 7 日…・入力）。
// データを絞る（ほかのパネルは選択と同じように絞り込む・強調する）か、共通の条件 :名前 に入れる。
import { useEffect, useMemo, useRef, useState } from "react";
import { XIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Note, Problem } from "@/components/app";
import { status } from "../core/esri";
import { cellText } from "../sql/csv";
import { clearHalf, halfFields } from "../ui/half-day";
import { fmtNum } from "../ui/sql/chart-model";
import { isAoiSelector, isTreeMode, newSelector, type Panel, type SelValue } from "./model";
import { AoiChooser } from "../ui/aoi/AoiField";
import { TreeSelectorBody } from "./TreeSelector";
import { DATE_PRESETS, aoiItems, isEmpty, selValueOfParams, selectorLabel } from "./selector";
import * as masters from "./masters";
import { numOf } from "./values";
import * as st from "./state";

type Cand = { value: string | number | null; count: number | null };
const keyOf = (v: string | number | null) => JSON.stringify(v);
const label = (v: string | number | null) => (v === null ? "（空）" : typeof v === "number" ? fmtNum(v) : cellText(v));

/** 今の値（データを絞るときは選択、共通の条件に入れるときは :名前 の値）。 */
export function selectorValue(p: Panel): SelValue | null {
  const s = p.selector;
  if (!s) return null;
  if (s.param) return selValueOfParams(s, st.values.value);
  return st.selections.value.find((x) => x.panel === p.id)?.pick ?? null;
}

/** 一覧の候補（決めた候補、なければ問いの答え。選んでいる値は答えになくても残す）。 */
function candidates(p: Panel, r: st.PanelResult | undefined, chosen: (string | number | null)[]): Cand[] {
  const s = p.selector ?? newSelector();
  let out: Cand[];
  if (s.values.length) out = s.values.map((v) => ({ value: v, count: null }));
  else {
    const a = r?.answer;
    if (!a) out = [];
    else {
      const ci = p.data ? Math.max(0, a.columns.indexOf(s.column)) : Math.max(0, s.column ? a.columns.indexOf(s.column) : 0);
      const ni = p.data ? a.columns.indexOf("件数") : -1;
      const seen = new Set<string>();
      out = [];
      for (const row of a.rows) {
        const raw = row[ci] as SqlValue;
        const v = typeof raw === "string" || typeof raw === "number" ? raw : typeof raw === "bigint" ? Number(raw) : null;
        const k = keyOf(v);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ value: v, count: ni >= 0 ? numOf(row[ni]) : null });
      }
    }
  }
  const have = new Set(out.map((c) => keyOf(c.value)));
  for (const v of chosen) if (!have.has(keyOf(v))) out.push({ value: v, count: 0 });
  return out;
}

export function SelectorBody({ p, r, docked = "" }: { p: Panel; r?: st.PanelResult; docked?: "" | "top" | "side" }) {
  const s = p.selector ?? newSelector();
  const v = selectorValue(p);
  const set = (next: SelValue | null) => st.setSelector(p, isEmpty(next) ? null : next);
  if (isAoiSelector(s)) {
    // 位置で絞る（関心地域・リスト・個人・描いた形）
    const label = selectorLabel(s, v, masters.context(), p.title).replace(/^.*? = /, "") || "すべて";
    return (
      <div className={cn("selector flex min-h-0 flex-col gap-1.5", docked !== "top" && "h-full")} data-mode="aoi">
        <AoiChooser items={aoiItems(v)} km={v?.lo ?? ""} label={label} name={p.title || "地域"} compact={docked === "top"}
          onChange={(items, km) => set(items.length ? { list: items, ...(km ? { lo: km } : {}) } : null)} />
      </div>
    );
  }
  if (!s.column && !s.values.length && !(s.param && !p.data)) return <Note className="m-auto">列が未選択{st.editing.value ? "（「編集…」で選択）" : ""}</Note>;
  if (isTreeMode(s.mode)) {
    if (!p.data) return <Note className="m-auto">データなし{st.editing.value ? "（「編集…」で元のデータを選択）" : ""}</Note>;
    return <div className={cn("selector flex min-h-0 flex-col gap-1.5", docked !== "top" && "h-full")} data-mode={s.mode}><TreeSelectorBody p={p} r={r} v={v} set={set} docked={docked} /></div>;
  }
  if (r?.state === "error" && !r.answer) return <Problem className="m-auto">{r.error}</Problem>;
  const body = s.mode === "list" ? <ListSel p={p} r={r} v={v} set={set} docked={docked} /> : s.mode === "number" ? <NumberSel p={p} r={r} v={v} set={set} /> : <DateSel p={p} r={r} v={v} set={set} />;
  return <div className={cn("selector flex min-h-0 flex-col gap-1.5", docked !== "top" && "h-full")} data-mode={s.mode}>{body}</div>;
}

function ListSel({ p, r, v, set, docked }: { p: Panel; r?: st.PanelResult; v: SelValue | null; set: (v: SelValue | null) => void; docked: string }) {
  const s = p.selector!;
  const chosen = v?.list ?? [];
  const cands = useMemo(() => candidates(p, r, chosen), [p, r, chosen]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = new Set(chosen.map(keyOf));
  const many = s.multiple;
  const toggle = (c: Cand) => {
    const k = keyOf(c.value);
    if (on.has(k)) set({ list: chosen.filter((x) => keyOf(x) !== k) });
    else set({ list: many ? [...chosen, c.value] : [c.value] });
  };
  const text = (c: Cand) => `${label(c.value)}${c.count !== null ? `（${c.count.toLocaleString("ja-JP")}）` : ""}`;
  if (s.style === "dropdown") {
    const at = chosen.length ? cands.findIndex((c) => keyOf(c.value) === keyOf(chosen[0])) : -1;
    return (
      <NativeSelect size="sm" className={cn(docked === "top" ? "w-48" : "w-full")} value={String(at)} aria-label={p.title || s.column}
        onChange={(e) => { const i = Number(e.target.value); set(i < 0 ? null : { list: [cands[i].value] }); }}>
        <NativeSelectOption value="-1">すべて</NativeSelectOption>
        {cands.map((c, i) => <NativeSelectOption key={keyOf(c.value)} value={String(i)}>{text(c)}</NativeSelectOption>)}
      </NativeSelect>
    );
  }
  if (s.style === "buttons") {
    return (
      <div className={cn("flex flex-wrap gap-1", docked !== "top" && "min-h-0 overflow-auto")} role="group" aria-label={p.title || s.column}>
        <Button variant={chosen.length ? "outline" : "secondary"} size="xs" aria-pressed={!chosen.length} onClick={() => set(null)}>すべて</Button>
        {cands.map((c) => {
          const k = keyOf(c.value);
          return <Button key={k} variant={on.has(k) ? "default" : "outline"} size="xs" aria-pressed={on.has(k)} onClick={() => toggle(c)}>{text(c)}</Button>;
        })}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-auto" role="group" aria-label={p.title || s.column}>
      {chosen.length ? <Button variant="ghost" size="xs" className="self-start" onClick={() => set(null)}>すべて解除</Button> : null}
      {cands.map((c) => {
        const k = keyOf(c.value);
        return (
          <label key={k} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-accent/50">
            <Checkbox checked={on.has(k)} onCheckedChange={() => toggle(c)} />
            <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{label(c.value)}</span>
            {c.count !== null ? <span className="text-muted-foreground tabular-nums">{c.count.toLocaleString("ja-JP")}</span> : null}
          </label>
        );
      })}
    </div>
  );
}

/** データの最小・最大（絞る前の全体）。 */
function bounds(r?: st.PanelResult): [unknown, unknown] {
  const a = r?.base ?? r?.answer;
  const row = a?.rows[0];
  if (!a || !row) return [null, null];
  const lo = a.columns.indexOf("最小");
  const hi = a.columns.indexOf("最大");
  return lo >= 0 && hi >= 0 ? [row[lo], row[hi]] : [null, null];
}

function RangeInputs({ type, lo, hi, set, min, max }: { type: "number" | "date"; lo: string; hi: string; set: (lo: string, hi: string) => void; min?: string; max?: string }) {
  const [a, setA] = useState(lo);
  const [b, setB] = useState(hi);
  const box = useRef<HTMLFormElement>(null);
  const [half, setHalf] = useState("");
  // ほかで変わった（期間のボタン・範囲を消す）: 打ちかけも消す
  useEffect(() => { setA(lo); setB(hi); clearHalf(box.current); setHalf(""); }, [lo, hi]);
  const apply = (x = a, y = b) => {
    const [bad] = halfFields(box.current);
    const now = bad ? `「${bad.getAttribute("aria-label")}」が${type === "date" ? "入力途中" : "数値以外"}。${type === "date" ? "入力の完了か消去が必要" : "修正か消去が必要"}（範囲は変更前のまま）` : "";
    setHalf(now);
    if (now) status(now, "warn");
    else if (x !== lo || y !== hi) set(x, y);
  };
  // 日付は選んだときに絞る（年を打っている途中の 0002 年などでは絞らない）。数は Enter か欄を離れたとき
  const typed = (x: string, y: string, v: string) => {
    setA(x);
    setB(y);
    if (type === "date" && /^[1-9]\d{3}-/.test(v)) apply(x, y);
  };
  const field = { type, min, max, className: cn("h-7 flex-1 text-xs", type === "date" ? "min-w-[7.25rem]" : "min-w-0"), onBlur: () => apply() };
  return (
    // 欄が 2 つで送るボタンのないフォームは Enter で送られないので、Enter はここで受ける
    <form ref={box} className="flex flex-wrap items-center gap-1" onSubmit={(e) => e.preventDefault()} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.target instanceof HTMLInputElement) apply(); }}>
      <Input {...field} value={a} placeholder={type === "number" ? min ?? "下限" : undefined} aria-label="から" onChange={(e) => typed(e.target.value, b, e.target.value)} />
      <span className="text-xs text-muted-foreground">〜</span>
      <Input {...field} value={b} placeholder={type === "number" ? max ?? "上限" : undefined} aria-label="まで" onChange={(e) => typed(a, e.target.value, e.target.value)} />
      {lo || hi ? <Button type="button" variant="ghost" size="icon-xs" aria-label="範囲をクリア" title="範囲をクリア" onClick={() => set("", "")}><XIcon /></Button> : null}
      {half ? <Note className="w-full text-destructive">{half}</Note> : null}
    </form>
  );
}

function NumberSel({ p, r, v, set }: { p: Panel; r?: st.PanelResult; v: SelValue | null; set: (v: SelValue | null) => void }) {
  const [blo, bhi] = bounds(r).map(numOf);
  const lo = v?.lo ?? "";
  const hi = v?.hi ?? "";
  const ok = blo !== null && bhi !== null && bhi > blo;
  const ints = ok && Number.isInteger(blo) && Number.isInteger(bhi);
  const step = ints ? 1 : ok ? (bhi! - blo!) / 100 : 1;
  const [drag, setDrag] = useState<number[] | null>(null);
  useEffect(() => setDrag(null), [lo, hi]);
  const now = drag ?? [lo !== "" ? Number(lo) : blo ?? 0, hi !== "" ? Number(hi) : bhi ?? 0];
  const put = (a: string, b: string) => set(a || b ? { ...(a ? { lo: a } : {}), ...(b ? { hi: b } : {}) } : null);
  const round = (x: number) => (ints ? String(Math.round(x)) : String(Number(x.toPrecision(6))));
  return (
    <>
      {ok ? (
        <div className="px-1.5 pt-1">
          <Slider min={blo!} max={bhi!} step={step} value={now} aria-label={p.title || p.selector!.column}
            onValueChange={setDrag}
            onValueCommit={([a, b]) => put(a <= blo! ? "" : round(a), b >= bhi! ? "" : round(b))} />
          <div className="flex justify-between pt-1 text-[11px] text-muted-foreground tabular-nums"><span>{fmtNum(now[0])}</span><span>{fmtNum(now[1])}</span></div>
        </div>
      ) : null}
      <RangeInputs type="number" lo={lo} hi={hi} set={put} min={blo !== null ? String(blo) : undefined} max={bhi !== null ? String(bhi) : undefined} />
    </>
  );
}

function DateSel({ r, v, set }: { p: Panel; r?: st.PanelResult; v: SelValue | null; set: (v: SelValue | null) => void }) {
  const [blo, bhi] = bounds(r);
  const preset = v?.preset ?? "";
  const put = (a: string, b: string) => set(a || b ? { ...(a ? { lo: a } : {}), ...(b ? { hi: b } : {}) } : null);
  return (
    <>
      <div className="flex flex-wrap gap-1" role="group" aria-label="期間">
        <Button variant={isEmpty(v) ? "secondary" : "outline"} size="xs" aria-pressed={isEmpty(v)} onClick={() => set(null)}>すべて</Button>
        {DATE_PRESETS.map(([k, l]) => <Button key={k} variant={preset === k ? "default" : "outline"} size="xs" aria-pressed={preset === k} onClick={() => set(preset === k ? null : { preset: k })}>{l}</Button>)}
      </div>
      <RangeInputs type="date" lo={preset ? "" : v?.lo ?? ""} hi={preset ? "" : v?.hi ?? ""} set={put} min={typeof blo === "string" ? blo : undefined} max={typeof bhi === "string" ? bhi : undefined} />
      {typeof blo === "string" && typeof bhi === "string" ? <Note>データ: {blo}〜{bhi}</Note> : null}
    </>
  );
}
