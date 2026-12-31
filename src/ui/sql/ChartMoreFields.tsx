// 足した形（タイムライン・サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー）の列を選ぶ欄。列は名前で（SQL の画面は番号を名前にして渡す）。
// 形ごとに: タイムライン = 行・始まり・終わり・色分け・進捗・前の作業、サンキー・ツリーマップ・サンバースト = 段（足す・外す）と値、
// 箱ひげ = 値と分ける列、レーダー = 名前と軸（数の列をチェックで 3 つ以上）。
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, InlineField, Note } from "@/components/app";
import { type MoreKind, LEVEL_KINDS, MAX_LEVELS, MAX_RADAR_AXES } from "./chart-more";

/** 列の決め方（名前。"" はなし）。 */
export interface MoreCols {
  x: string;
  ys: string[];
  color: string;
  levels: string[];
}

type Kind = "number" | "date" | "text" | undefined;

function Pick({ label, value, columns, none, onChange }: { label: string; value: string; columns: string[]; none?: string; onChange: (v: string) => void }) {
  const list = value && !columns.includes(value) ? [value, ...columns] : columns;
  return (
    <InlineField label={label}>
      <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
        {none !== undefined || !value ? <NativeSelectOption value="">{none ?? "列を選択"}</NativeSelectOption> : null}
        {list.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
      </NativeSelect>
    </InlineField>
  );
}

/** 番号の決め方 → 名前（SQL の画面）。 */
export function colsOf(spec: { x: number; ys: number[]; color: number; levels?: number[] }, columns: string[]): MoreCols {
  const name = (i: number) => (i >= 0 && i < columns.length ? columns[i] : "");
  return { x: name(spec.x), ys: spec.ys.map(name), color: name(spec.color), levels: (spec.levels ?? []).map(name) };
}

/** 名前 → 番号の決め方（ない列は -1。段は外す）。 */
export function specOfCols(v: MoreCols, columns: string[]): { x: number; ys: number[]; color: number; levels: number[] } {
  const at = (n: string) => (n ? columns.indexOf(n) : -1);
  const ys = v.ys.map(at);
  return { x: at(v.x), ys: ys.length ? ys : [-1], color: at(v.color), levels: v.levels.map(at).filter((i) => i >= 0) };
}

/** 形の説明（欄の下に）。 */
export const MORE_HINT: Record<MoreKind, string> = {
  timeline: "行ごとに、開始〜終了を帯で表示（終了なしは点）。進捗（0〜1 か 0〜100 の数）は帯の濃い部分と % で表示。前の作業（行の名前。複数は「、」で区切る）からは矢印で接続。Ctrl＋ホイールで拡大、ドラッグで移動。クリックでその記録を選択",
  sankey: "段の列の値から次の段の値へ、件数（値の列の合計）の太さで流れを表示。節・流れのクリックでその記録を選択",
  treemap: "段の列（大分類 ▸ 分類 …）の値ごとの件数（値の列の合計）を面積で表示。四角のクリックでその記録を選択",
  sunburst: "段の列の値ごとの件数（値の列の合計）を、内側から外側への輪で表示。扇のクリックでその記録を選択",
  box: "値の列のばらつき（最小・四分位・中央値・最大、外れ値は点）。分ける列の値ごとに箱を表示",
  radar: "名前ごとに、軸の列の値（同じ名前の行は平均）を多角形で比較",
  funnel: "段の列に値（空・0・なし 以外）のある行を、その段に進んだ記録として集計（前の段に進んだ記録のみ）。右は進まなかった数。クリックでその記録を選択",
};

export function MoreColumns({ kind, columns, kindOf, value, onChange }: {
  kind: MoreKind; columns: string[]; kindOf?: (column: string) => Kind; value: MoreCols; onChange: (v: MoreCols) => void;
}) {
  const known = (c: string) => kindOf?.(c);
  const nums = columns.filter((c) => known(c) === undefined || known(c) === "number");
  const times = columns.filter((c) => known(c) !== "text");
  const set = (patch: Partial<MoreCols>) => onChange({ ...value, ...patch });
  if (kind === "timeline") {
    const [start = "", end = "", done = ""] = value.ys;
    const setTimes = (v: string[]) => set({ ys: v[2] ? v : v.slice(0, 2) });
    return (
      <>
        <Pick label="行" value={value.x} columns={columns} onChange={(x) => set({ x })} />
        <Pick label="開始" value={start} columns={times} onChange={(v) => setTimes([v, end, done])} />
        <Pick label="終了" value={end} columns={times} none="なし（点）" onChange={(v) => setTimes([start, v, done])} />
        <Pick label="色分け" value={value.color} columns={columns} none="なし" onChange={(color) => set({ color })} />
        <Pick label="進捗" value={done} columns={columns.filter((c) => known(c) !== "date")} none="なし" onChange={(v) => setTimes([start, end, v])} />
        <Pick label="前の作業" value={value.levels[0] ?? ""} columns={columns.filter((c) => c !== value.x)} none="なし" onChange={(v) => set({ levels: v ? [v] : [] })} />
      </>
    );
  }
  if (LEVEL_KINDS.has(kind)) {
    const stages = [value.x, ...value.levels];
    const setStage = (k: number, v: string) => {
      const next = [...stages];
      next[k] = v;
      set({ x: next[0] ?? "", levels: next.slice(1) });
    };
    const need = kind === "sankey" || kind === "funnel" ? 2 : 1;
    return (
      <>
        {stages.map((s, k) => (
          <span key={k} className="inline-flex items-center gap-0.5">
            <Pick label={`段 ${k + 1}`} value={s} columns={columns} onChange={(v) => setStage(k, v)} />
            {k >= need ? (
              <Button variant="ghost" size="icon-xs" aria-label={`段 ${k + 1} を削除`} onClick={() => set({ levels: value.levels.filter((_l, i) => i !== k - 1) })}><XIcon /></Button>
            ) : null}
          </span>
        ))}
        {stages.length < need ? <Pick label={`段 ${stages.length + 1}`} value="" columns={columns} onChange={(v) => setStage(stages.length, v)} /> : null}
        {stages.length >= need && stages.length < MAX_LEVELS ? (
          <Button variant="outline" size="xs" className="moreAddLevel" onClick={() => set({ levels: [...value.levels, columns.find((c) => !stages.includes(c)) ?? ""] })}><PlusIcon />段を追加</Button>
        ) : null}
        {kind === "funnel"
          ? <Pick label="分割" value={value.color} columns={columns.filter((c) => !stages.includes(c))} none="なし（1 つ）" onChange={(color) => set({ color })} />
          : <Pick label="値" value={value.ys[0] ?? ""} columns={nums} none="件数" onChange={(v) => set({ ys: v ? [v] : [] })} />}
      </>
    );
  }
  if (kind === "box") {
    return (
      <>
        <Pick label="値" value={value.x} columns={nums} onChange={(x) => set({ x })} />
        <Pick label="分割" value={value.color} columns={columns.filter((c) => c !== value.x)} none="なし（1 つの箱）" onChange={(color) => set({ color })} />
      </>
    );
  }
  // レーダー
  const axes = value.ys.filter(Boolean);
  return (
    <>
      <Pick label="名前" value={value.x} columns={columns} onChange={(x) => set({ x })} />
      <InlineField label="軸">
        <span className="moreAxes inline-flex flex-wrap items-center gap-x-2">
          {nums.filter((c) => c !== value.x).map((c) => (
            <Check key={c} checked={axes.includes(c)} disabled={!axes.includes(c) && axes.length >= MAX_RADAR_AXES}
              onChange={(on) => set({ ys: on ? [...axes, c] : axes.filter((a) => a !== c) })}>{c}</Check>
          ))}
        </span>
      </InlineField>
      {axes.length < 3 ? <Note className="text-destructive">軸は 3 つ以上</Note> : null}
    </>
  );
}
