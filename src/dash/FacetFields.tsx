// パネルの編集の窓の、グラフの欄「分けて並べる」（列・並び・縦軸・数）。
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { FieldRow } from "@/components/app";
import { FACET_COUNTS, FACET_SORTS, newFacet, type FacetSort, type FacetSpec } from "./facet";
import type { Panel } from "./model";

/** columns: 選べる列、pie: 円（縦軸なし）。 */
export function FacetFields({ value, columns, pie, onChange }: { value: Panel["facet"]; columns: string[]; pie: boolean; onChange: (f: FacetSpec | undefined) => void }) {
  const put = (patch: Partial<FacetSpec>) => { if (value) onChange({ ...value, ...patch }); };
  const list = value && !columns.includes(value.column) ? [value.column, ...columns] : columns;
  const counts = value && !FACET_COUNTS.includes(value.max) ? [...FACET_COUNTS, value.max].sort((a, b) => a - b) : FACET_COUNTS;
  return (
    <FieldRow label="分割して並べる" note={value ? "横に並ぶ数はパネルの幅に応じて自動（収まらない分は縦にスクロール）。「変化の大きい順」は前半と後半の平均の差の順" : "列の値ごとに、同じ形の小さなグラフを並べて比較"}>
      <NativeSelect size="sm" value={value?.column ?? ""} aria-label="分割する列" onChange={(e) => { const column = e.target.value; onChange(column ? { ...(value ?? newFacet(column)), column } : undefined); }}>
        <NativeSelectOption value="">分割しない</NativeSelectOption>
        {list.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
      </NativeSelect>
      {value ? (
        <>
          <NativeSelect size="sm" value={value.sort} aria-label="グラフの並び順" onChange={(e) => put({ sort: e.target.value as FacetSort })}>
            {FACET_SORTS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
          {pie ? null : (
            <NativeSelect size="sm" value={value.axis} aria-label="縦軸" title="値の軸の範囲" onChange={(e) => put({ axis: e.target.value as FacetSpec["axis"] })}>
              <NativeSelectOption value="same">縦軸を統一</NativeSelectOption>
              <NativeSelectOption value="own">縦軸は個別</NativeSelectOption>
            </NativeSelect>
          )}
          <NativeSelect size="sm" value={String(value.max)} aria-label="表示する数" onChange={(e) => put({ max: Number(e.target.value) })}>
            {counts.map((n) => <NativeSelectOption key={n} value={String(n)}>{n} まで</NativeSelectOption>)}
          </NativeSelect>
        </>
      ) : null}
    </FieldRow>
  );
}
