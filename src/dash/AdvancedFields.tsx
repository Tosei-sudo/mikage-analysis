// パネルの編集の窓の、第 4 弾（高度 10）の欄: 目標・見通し・ドリルダウン・ドリルスルー・前の期間と比べる・空間の集計。
import { useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { CommitInput, FieldRow, Note, Notice } from "@/components/app";
import { COMPARED, TIME_BINS, isParamName, type BuildSpec, type Panel, type TimeBin } from "./model";
import { GOAL_KINDS, GOAL_METHODS, GOAL_SPANS, newGoal, type GoalKind, type GoalMethod, type GoalSpan, type GoalSpec } from "./forecast";
import { MAX_LEVELS, timeLadder, type DrillLevel, type ThroughSpec } from "./drill";
import { COMPARE_HOWS, type CompareHow } from "./compare";
import { MAX_KM, SPATIAL_HOWS, spatialAtOf, type SpatialHow, type SpatialSpec } from "./spatial";
import { quoteName } from "../sql/text";
import { homeId } from "./review";
import * as st from "./state";

type Set = (patch: Partial<Panel>) => void;

function ColumnPick({ value, columns, onChange, none, label }: { value: string; columns: string[]; onChange: (v: string) => void; none: string; label: string }) {
  const list = value && !columns.includes(value) ? [value, ...columns] : columns;
  return (
    <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{none}</NativeSelectOption>
      {list.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
    </NativeSelect>
  );
}

const numOr = (t: string, d: number) => (t.trim() !== "" && Number.isFinite(Number(t)) ? Number(t) : d);

// ---- 目標・見通し ------------------------------------------------------------------------------------------

export function GoalFields({ p, set, columns }: { p: Panel; set: Set; columns: string[] }) {
  const g: GoalSpec = p.goal ?? newGoal();
  const put = (patch: Partial<GoalSpec>) => set({ goal: { ...g, ...patch } });
  const word = g.kind === "limit" ? "上限" : "目標";
  return (
    <>
      <FieldRow label="目標・上限" note={g.kind === "limit" ? "超えてはならない値（年間上限など）。見通しが超過すると赤" : "達成したい値。見通しが未達だと黄"}>
        <NativeSelect size="sm" value={g.kind} aria-label="目標・上限の別" onChange={(e) => put({ kind: e.target.value as GoalKind })}>
          {GOAL_KINDS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        <CommitInput className="h-7 w-28 text-xs" inputMode="decimal" value={g.target} aria-label={`${word}の値`} disabled={Boolean(g.targetColumn)} onCommit={(t) => put({ target: numOr(t, g.target) })} />
        <ColumnPick value={g.targetColumn} columns={columns} none="数値で指定" label={`${word}の列`} onChange={(v) => put({ targetColumn: v })} />
      </FieldRow>
      <FieldRow label="集計する値" note="問いの結果の日時の列と値の列（記録 1 件が 1 行でも、日ごとの集計でも可）。期間の開始から累計">
        <ColumnPick value={g.time} columns={columns} none="日時: 自動" label="日時の列" onChange={(v) => put({ time: v })} />
        <ColumnPick value={g.value} columns={columns} none="値: 件数（行の数）" label="合計する値の列" onChange={(v) => put({ value: v })} />
      </FieldRow>
      <FieldRow label="期間と見通し" note="現在の期間の開始から今日までの累計と、期末の見通し（前年の推移を使う場合は、前年の同じ期間の行が必要）">
        <NativeSelect size="sm" value={g.span} aria-label="期間" onChange={(e) => put({ span: e.target.value as GoalSpan })}>
          {GOAL_SPANS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        <NativeSelect size="sm" value={g.method} aria-label="見通しの計算方法" onChange={(e) => put({ method: e.target.value as GoalMethod })}>
          {GOAL_METHODS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <FieldRow label="単位と桁">
        <Input className="h-7 w-24 text-xs" value={g.unit} aria-label="単位" placeholder="件" onChange={(e) => put({ unit: e.target.value })} />
        <NativeSelect size="sm" value={g.digits === null ? "" : String(g.digits)} aria-label="小数の桁数" onChange={(e) => put({ digits: e.target.value === "" ? null : Number(e.target.value) })}>
          <NativeSelectOption value="">桁: 自動</NativeSelectOption>
          {[0, 1, 2, 3].map((d) => <NativeSelectOption key={d} value={String(d)}>小数 {d} 桁</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
    </>
  );
}

// ---- ドリルダウン・ドリルスルー ----------------------------------------------------------------------------------

/** ドリルダウンの段（データから項目と値を選んだグラフ・表）。 */
export function DrillFields({ p, set, b, columns }: { p: Panel; set: Set; b: BuildSpec; columns: string[] }) {
  const levels = p.drill?.levels ?? [];
  const put = (next: DrillLevel[]) => set({ drill: next.length ? { levels: next.slice(0, MAX_LEVELS) } : undefined });
  const ladder = timeLadder(b);
  return (
    <FieldRow label="ドリルダウン" note="閲覧者が値を右クリックして「〇〇の内訳を表示」を選択すると、次の段で詳細を表示（上のパンくずで戻る）">
      <div className="flex w-full flex-col gap-1">
        {levels.map((l, i) => (
          <div key={i} className="drillLevel flex flex-wrap items-center gap-1 text-xs">
            <span className="w-10 text-muted-foreground">{i + 1} 段目</span>
            <ColumnPick value={l.column} columns={columns} none="列を選択" label={`${i + 1} 段目の列`} onChange={(v) => put(levels.map((x, k) => (k === i ? { ...x, column: v } : x)))} />
            <NativeSelect size="sm" value={l.time} aria-label={`${i + 1} 段目のまとめ方`} onChange={(e) => put(levels.map((x, k) => (k === i ? { ...x, time: e.target.value as TimeBin } : x)))}>
              {TIME_BINS.map(([k, t]) => <NativeSelectOption key={k} value={k}>{t}</NativeSelectOption>)}
            </NativeSelect>
            <Button variant="ghost" size="icon-xs" aria-label={`${i + 1} 段目を削除`} onClick={() => put(levels.filter((_x, k) => k !== i))}><XIcon /></Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-1">
          <Button variant="outline" size="xs" disabled={levels.length >= MAX_LEVELS || !b.group} onClick={() => put([...levels, { column: "", time: "" }])}><PlusIcon />段を追加</Button>
          {ladder.length && !levels.length ? <Button variant="outline" size="xs" onClick={() => put(ladder)}>日時で詳細化（{ladder.map((l) => TIME_BINS.find(([k]) => k === l.time)?.[1]).join(" → ")}）</Button> : null}
        </div>
        {!b.group ? <Note>項目の列を選択すると設定可能</Note> : null}
      </div>
    </FieldRow>
  );
}

/** ドリルスルー（押した値を共通の条件にして別のダッシュボードを開く）。 */
export function ThroughFields({ p, set, columns }: { p: Panel; set: Set; columns: string[] }) {
  const t: ThroughSpec | undefined = p.through;
  const items = (st.listing.value?.items ?? []).filter((x) => !st.item.value || x.id !== homeId(st.item.value));
  const put = (patch: Partial<ThroughSpec> | null) => set({ through: patch === null ? undefined : { ...(t ?? { dashboard: "", param: "", column: "", label: "" }), ...patch } });
  const bad = t && (!t.dashboard || !isParamName(t.param));
  return (
    <FieldRow label="別のダッシュボードで開く" note="閲覧者が値を右クリックすると、その値を移動先の共通の条件 :名前 に渡して開く（ドリルスルー。移動先の「戻る」で戻る）">
      <NativeSelect size="sm" value={t?.dashboard ?? ""} aria-label="開くダッシュボード" onChange={(e) => (e.target.value ? put({ dashboard: e.target.value }) : put(null))}>
        <NativeSelectOption value="">しない</NativeSelectOption>
        {t?.dashboard && !items.some((x) => x.id === t.dashboard) ? <NativeSelectOption value={t.dashboard}>（一覧にない {t.dashboard}）</NativeSelectOption> : null}
        {items.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.title}</NativeSelectOption>)}
      </NativeSelect>
      {t ? (
        <>
          <span className="inline-flex items-center gap-1 text-xs">:
            <Input className="h-7 w-28 text-xs" value={t.param} aria-label="移動先の :名前" aria-invalid={!isParamName(t.param)} placeholder="名前" onChange={(e) => put({ param: e.target.value.trim() })} />
          </span>
          <ColumnPick value={t.column} columns={columns} none="値: 押した項目" label="渡す値の列" onChange={(v) => put({ column: v })} />
          <Input className="h-7 w-48 text-xs" value={t.label} aria-label="メニューの文字" placeholder="メニューの文字（例: 詳細を表示）" onChange={(e) => put({ label: e.target.value })} />
          {bad ? <Notice tone="warn" className="w-full">開くダッシュボードと :名前（文字で始め、文字・数字・_ のみ使用可能）を入力</Notice> : null}
        </>
      ) : null}
    </FieldRow>
  );
}

export const throughOk = (p: Panel) => !p.through || (Boolean(p.through.dashboard) && isParamName(p.through.param));

// ---- 前の期間と比べる ------------------------------------------------------------------------------------------

export function CompareField({ p, set }: { p: Panel; set: Set }) {
  if (!COMPARED.has(p.kind)) return null;
  const hasPeriod = Boolean(st.layout.value.period) || Boolean(st.layout.value.timebar);
  return (
    <FieldRow label="前の期間と比較" note={hasPeriod ? "上の欄で選択した期間と、前の期間・前年の同じ期間を並べて表示（数値・ゲージは増減と増減率）" : "ダッシュボードの「設定…」で期間の切り替えを表示すると使用可能"}>
      <NativeSelect size="sm" value={p.compare ?? ""} aria-label="前の期間と比較" onChange={(e) => set({ compare: (e.target.value || undefined) as CompareHow | undefined })}>
        <NativeSelectOption value="">比較しない</NativeSelectOption>
        {COMPARE_HOWS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}と</NativeSelectOption>)}
      </NativeSelect>
    </FieldRow>
  );
}

// ---- 空間の集計 ------------------------------------------------------------------------------------------

/** 面のデータ（このパネルのデータ）ごとに、別のデータの記録のうち面の中・近くのものを数える。 */
export function SpatialFields({ p, b, setBuild }: { p: Panel; b: BuildSpec; setBuild: (patch: Partial<BuildSpec>) => void }) {
  const others = st.layout.value.data.map((d) => d.name).filter((n) => n !== p.data);
  const s = b.spatial;
  const [noAt, setNoAt] = useState("");
  if (!others.length && !s) return null;
  const shapeCol = st.dataColumns(p.data).find((c) => /^SHAPE$/i.test(c)) ?? "SHAPE";
  // 記録のデータの位置の列（読み込んだ表の始めの行で見る）
  const atOf = (records: string) => {
    try {
      const r = st.tryLocal(`SELECT * FROM ${quoteName(records)} LIMIT 200`);
      return spatialAtOf(r.columns, r.rows);
    } catch {
      return null;
    }
  };
  const choose = (records: string) => {
    setNoAt("");
    if (!records) {
      setBuild({ spatial: undefined });
      return;
    }
    const at = atOf(records) ?? (s?.records === records ? s.at : null);
    setBuild({ spatial: at ? { records, at, how: s?.how ?? "inside", km: s?.km ?? 1, shape: s?.shape ?? shapeCol } : undefined, of: "" });
    if (!at) setNoAt(records);
  };
  const put = (patch: Partial<SpatialSpec>) => s && setBuild({ spatial: { ...s, ...patch } });
  return (
    <FieldRow label="空間の集計" note="このデータの面（地名・関心地域の形）ごとに、面の内側・近くにある別のデータの記録を集計（SQL は不要。地図は面を色分け）">
      <NativeSelect size="sm" value={s?.records ?? ""} aria-label="集計する記録のデータ" onChange={(e) => choose(e.target.value)}>
        <NativeSelectOption value="">しない</NativeSelectOption>
        {others.map((n) => <NativeSelectOption key={n} value={n}>データ「{n}」の記録を</NativeSelectOption>)}
      </NativeSelect>
      {s ? (
        <>
          <NativeSelect size="sm" value={s.how} aria-label="集計方法" onChange={(e) => put({ how: e.target.value as SpatialHow })}>
            {SPATIAL_HOWS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
          </NativeSelect>
          {s.how === "near" ? (
            <span className="inline-flex items-center gap-1 text-xs">
              <CommitInput className="h-7 w-20 text-xs" inputMode="decimal" value={s.km} aria-label="距離（km）" onCommit={(t) => put({ km: Math.min(MAX_KM, Math.max(0.01, numOr(t, s.km))) })} />km 以内
            </span>
          ) : null}
          <Note className="w-full">記録の位置: {s.at.kind === "wkt" ? `形状の列 ${s.at.col}` : `経度 ${s.at.lon}・緯度 ${s.at.lat}`}。面の形: {s.shape}{!b.group ? "。面の名前の列（項目）を選択" : ""}</Note>
        </>
      ) : noAt ? <Notice tone="warn" className="w-full">データ「{noAt}」に位置の列（SHAPE か経度と緯度）なし（読み込み前なら、読み込んでから選択）</Notice> : null}
    </FieldRow>
  );
}
