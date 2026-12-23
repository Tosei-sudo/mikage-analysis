// パネルの編集の窓の、クロス集計表の欄（行・列・値、小計・合計・色、並び、見せ方）。
import { useMemo, type ReactNode } from "react";
import { ArrowLeftIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, CommitInput, FieldRow, Note, Notice } from "@/components/app";
import { niceWidth } from "../sql/bins";
import { quoteName } from "../sql/text";
import { COMPARE_HOWS, type CompareHow } from "./compare";
import {
  CROSS_SORTS, MAX_COL_DIMS, MAX_COLS, MAX_DEPTH, MAX_LINES, MAX_ROW_DIMS, MAX_VALUES, newCross, sameDim, valueName,
  type CrossDim, type CrossShow, type CrossSort, type CrossSpec, type CrossValue,
} from "./cross";
import { metricsFor } from "./metrics";
import { type BuildSpec, type Measure, type Panel, type TimeBin, MEASURES, TIME_BINS } from "./model";
import * as st from "./state";

/** そのままだとこれより多くの値になる数の列は、はじめから幅ごとに。 */
const MANY = 30;

/** 1 つの値を読む（読めなければ 0）。 */
function count(sql: string): number {
  try {
    return Number(st.tryLocal(sql).rows[0]?.[0] ?? 0);
  } catch {
    return 0;
  }
}
/** 分類の道筋（「船舶 > 貨物船」）の段の数（道筋でない列は 1）。 */
const depthOf = (data: string, column: string) => Math.min(MAX_DEPTH, count(`SELECT MAX(length(${quoteName(column)}) - length(replace(${quoteName(column)}, ' > ', '  '))) + 1 FROM ${quoteName(data)}`) || 1);

/** 集計（項目と値）から、クロス集計表のはじめの決め方。 */
export function crossFromBuild(b: BuildSpec | null): CrossSpec {
  const s = newCross();
  if (!b) return s;
  const dim = (column: string, time: TimeBin = "", width = 0): CrossDim[] => (column ? [{ column, time, ...(width ? { width } : {}) }] : []);
  const value: CrossValue = b.metric ? { measure: "count", of: "", metric: b.metric } : { measure: b.measure, of: b.of };
  return { ...s, rows: b.time ? [] : dim(b.group, "", b.width), cols: b.time ? dim(b.group, b.time) : dim(b.split), values: value.measure !== "count" && !value.of ? s.values : [value] };
}

function Chip({ children, label, onRemove, onEarlier }: { children: ReactNode; label: string; onRemove?: () => void; onEarlier?: () => void }) {
  return (
    <span className="crossChip inline-flex items-center gap-1 rounded-md border bg-muted/40 py-0.5 pr-0.5 pl-2 text-xs">
      {children}
      {onEarlier ? <Button variant="ghost" size="icon-xs" className="size-5" aria-label={`${label}を前へ`} title="前へ（外側の見出しに）" onClick={onEarlier}><ArrowLeftIcon /></Button> : null}
      {onRemove ? <Button variant="ghost" size="icon-xs" className="size-5" aria-label={`${label}を外す`} title="外す" onClick={onRemove}><XIcon /></Button> : null}
    </span>
  );
}

function Dims({ name, dims, other, max, data, columns, onChange }: { name: "行" | "列"; dims: CrossDim[]; other: CrossDim[]; max: number; data: string; columns: string[]; onChange: (dims: CrossDim[]) => void }) {
  const kinds = st.dataKinds(data);
  const depths = useMemo(() => Object.fromEntries(dims.filter((d) => kinds[d.column] === "text").map((d) => [d.column, depthOf(data, d.column)])), [dims, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const widthOf = (column: string) => { const r = st.dataRange(data, column); return r ? niceWidth(r[0], r[1]) : 1; };
  const put = (i: number, patch: Partial<CrossDim>) => onChange(dims.map((d, k) => (k === i ? { ...d, ...patch } : d)));
  const add = (column: string) => {
    const kind = kinds[column];
    const room = max - dims.length;
    const taken = (d: CrossDim) => [...dims, ...other].some((x) => sameDim(x, d));
    let more: CrossDim[] = [{ column, time: "" }];
    if (kind === "date") more = [{ column, time: "month" }];
    else if (kind === "number" && count(`SELECT COUNT(DISTINCT ${quoteName(column)}) FROM ${quoteName(data)}`) > MANY) more = [{ column, time: "", width: widthOf(column) }];
    // 分類の道筋の列: 行は 1 段目（大分類）と、その下の分類の 2 段に。列は 1 段目だけ
    else if (kind === "text" && depthOf(data, column) > 1) more = name === "行" && room > 1 ? [{ column, time: "", depth: 1 }, { column, time: "" }] : [{ column, time: "", depth: 1 }];
    onChange([...dims, ...more.filter((d) => !taken(d))].slice(0, max));
  };
  return (
    <>
      {dims.map((d, i) => {
        const kind = kinds[d.column];
        const deep = Math.max(depths[d.column] ?? 1, d.depth ?? 1);
        return (
          <Chip key={i} label={`${name}「${d.column}」`} onRemove={() => onChange(dims.filter((_x, k) => k !== i))}
            onEarlier={i ? () => onChange(dims.map((x, k) => (k === i - 1 ? d : k === i ? dims[i - 1] : x))) : undefined}>
            <span className="max-w-48 overflow-hidden text-ellipsis whitespace-nowrap" title={d.column}>{d.column}</span>
            {kind === "date" || d.time ? (
              <NativeSelect size="sm" className="h-6 py-0 text-xs" value={d.time} aria-label={`${name}「${d.column}」のまとめ方`} onChange={(e) => put(i, { time: e.target.value as TimeBin })}>
                {TIME_BINS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              </NativeSelect>
            ) : kind === "number" || d.width ? (
              <>
                <NativeSelect size="sm" className="h-6 py-0 text-xs" value={d.width ? "width" : ""} aria-label={`${name}「${d.column}」のまとめ方`} onChange={(e) => put(i, { width: e.target.value ? widthOf(d.column) : undefined })}>
                  <NativeSelectOption value="">そのまま</NativeSelectOption>
                  <NativeSelectOption value="width">幅ごと</NativeSelectOption>
                </NativeSelect>
                {d.width ? <CommitInput className="h-6 w-16 text-xs" type="number" min="0" step="any" value={String(d.width)} aria-label={`${name}「${d.column}」の幅`} onCommit={(v) => { const w = Number(v); if (Number.isFinite(w) && w > 0) put(i, { width: w }); }} /> : null}
              </>
            ) : deep > 1 ? (
              <NativeSelect size="sm" className="h-6 py-0 text-xs" value={String(d.depth ?? "")} aria-label={`${name}「${d.column}」の段`} onChange={(e) => put(i, { depth: Number(e.target.value) || undefined })}>
                <NativeSelectOption value="">いちばん下まで</NativeSelectOption>
                {Array.from({ length: Math.max(deep - 1, d.depth ?? 0) }, (_x, k) => <NativeSelectOption key={k} value={String(k + 1)}>{k + 1} 段目{k ? "まで" : ""}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
          </Chip>
        );
      })}
      {dims.length < max ? (
        <NativeSelect size="sm" value="" aria-label={`${name}に足す列`} disabled={!columns.length} onChange={(e) => { if (e.target.value) add(e.target.value); }}>
          <NativeSelectOption value="">＋ 列を追加</NativeSelectOption>
          {columns.filter((c) => !/^SHAPE$/i.test(c)).map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
        </NativeSelect>
      ) : null}
    </>
  );
}

export function CrossFields({ p, set, columns }: { p: Panel; set: (patch: Partial<Panel>) => void; columns: string[] }) {
  const s = p.cross ?? newCross();
  const put = (patch: Partial<CrossSpec>) => set({ cross: { ...s, ...patch } });
  if (!p.data) return <Notice tone="warn">{st.layout.value.data.length ? "元のデータを選択" : "クロス集計表はデータから作成（データは上の「データ…」で追加）"}</Notice>;
  const metrics = metricsFor(st.layout.value.metrics ?? [], p.data);
  const putValue = (i: number, v: CrossValue) => put({ values: s.values.map((x, k) => (k === i ? v : x)) });
  const names = s.values.map(valueName);
  return (
    <>
      {!columns.length ? <Notice tone="warn">データ「{p.data}」の読み込み待ち（読めると列を選択可能）</Notice> : null}
      <FieldRow label="行" note={`${MAX_ROW_DIMS} 段まで。日時は日・週・月・四半期・年ごと、数は幅ごと、分類は段ごと`}>
        <Dims name="行" dims={s.rows} other={s.cols} max={MAX_ROW_DIMS} data={p.data} columns={columns} onChange={(rows) => put({ rows })} />
      </FieldRow>
      <FieldRow label="列" note={`${MAX_COL_DIMS} 段まで`}>
        <Dims name="列" dims={s.cols} other={s.rows} max={MAX_COL_DIMS} data={p.data} columns={columns} onChange={(cols) => put({ cols })} />
      </FieldRow>
      <FieldRow label="値" note="小計・合計も、ますの値を足さずに元の記録から集計（平均・種類の数も正しい値）">
        {s.values.map((v, i) => (
          <Chip key={i} label={`値「${names[i]}」`} onRemove={s.values.length > 1 ? () => put({ values: s.values.filter((_x, k) => k !== i) }) : undefined}>
            <NativeSelect size="sm" className="h-6 py-0 text-xs" value={v.metric ? `指標:${v.metric}` : v.measure} aria-label={`値 ${i + 1} の集計`} onChange={(e) => {
              const t = e.target.value;
              putValue(i, t.startsWith("指標:") ? { measure: "count", of: "", metric: t.slice(3) } : { measure: t as Measure, of: t === "count" ? "" : v.of });
            }}>
              {MEASURES.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              {metrics.map((m) => <NativeSelectOption key={m.name} value={`指標:${m.name}`}>指標「{m.name}」{m.unit ? `（${m.unit}）` : ""}</NativeSelectOption>)}
              {v.metric && !metrics.some((m) => m.name === v.metric) ? <NativeSelectOption value={`指標:${v.metric}`}>指標「{v.metric}」（なし）</NativeSelectOption> : null}
            </NativeSelect>
            {v.measure !== "count" && !v.metric ? (
              <NativeSelect size="sm" className="h-6 py-0 text-xs" value={v.of} aria-label={`値 ${i + 1} の列`} onChange={(e) => putValue(i, { ...v, of: e.target.value })}>
                <NativeSelectOption value="">値の列を選択</NativeSelectOption>
                {[...(v.of && !columns.includes(v.of) ? [v.of] : []), ...columns].map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
          </Chip>
        ))}
        {s.values.length < MAX_VALUES ? (
          <Button variant="outline" size="xs" onClick={() => put({ values: [...s.values, names.includes("件数") ? { measure: "avg", of: "" } : { measure: "count", of: "" }] })}>＋ 値を追加</Button>
        ) : null}
      </FieldRow>
      <FieldRow label="出すもの">
        <Check checked={s.subtotal} onChange={(v) => put({ subtotal: v })}>小計</Check>
        <Check checked={s.total} onChange={(v) => put({ total: v })}>合計</Check>
        <Check checked={s.heat} onChange={(v) => put({ heat: v })}>数の濃さで色</Check>
      </FieldRow>
      <FieldRow label="並び" note="日時と数の幅は、いつも時・数の順。見る人は列の見出しで並べ替え">
        <NativeSelect size="sm" value={s.sort} aria-label="並び" onChange={(e) => put({ sort: e.target.value as CrossSort })}>
          {CROSS_SORTS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="見せ方" note="開いたときの見せ方。見る人は題の横で切り替え">
        <NativeSelect size="sm" value={s.show} aria-label="はじめの見せ方" onChange={(e) => put({ show: e.target.value as CrossShow })}>
          {([["value", "値のまま"], ["row", "行の %"], ["col", "列の %"], ["all", "全体の %"], ["diff", "前の期間との差"]] as [CrossShow, string][]).map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        <span className="inline-flex items-center gap-1 text-xs">比べる相手
          <NativeSelect size="sm" value={s.how} aria-label="比べる相手" onChange={(e) => put({ how: e.target.value as CompareHow })}>
            {COMPARE_HOWS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
        </span>
      </FieldRow>
      <Note>表に出すのは行 {MAX_LINES.toLocaleString("ja-JP")}・列 {MAX_COLS} まで（省いた分も合計には入る）</Note>
    </>
  );
}
