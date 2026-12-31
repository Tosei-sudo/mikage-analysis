// パネルの編集: MIKAGE の観測記録の分析のパネル（活動の推移・いつもと違う動き・2 時期の変化・可動部）の決め方。
// 列（観測記録の列の見当）は動静表・カードと同じ ObsFields。ここは部品ごとの決め方だけ。
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, FieldRow } from "@/components/app";
import type { Panel, PanelKind } from "./model";
import {
  type ChangeBack, type PartsUnit, type PartsView, type TrendBy, type TrendUnit, CHANGE_BACKS, CHANGE_KM, CHANGE_SPANS, PARTS_UNITS, PARTS_VIEWS, TREND_BYS, TREND_UNITS,
  UNUSUAL_DAYS, UNUSUAL_FACTORS, UNUSUAL_GAP_DAYS, UNUSUAL_KM, newChange, newParts, newTrend, newUnusual,
} from "./obs-more";
import { kmText } from "./obs-unusual";

type Set = (patch: Partial<Panel>) => void;

/** パネルの編集の「記録」の説明。 */
export const MORE_NOTES: Partial<Record<PanelKind, string>> = {
  obsTrend: "データの観測記録を、値・地名・格子ごとに直近の区間と平常（前の 8 区間の平均）で比較（期間より前の記録も平常の計算に使用）",
  obsUnusual: "データの観測記録から、個体ごとの通常の場所・確認の間隔と異なる個体を検出",
  obsChange: "データの観測記録を 2 つの期間で比較し、増えた・消えた・動いた個体を表示",
  obsParts: "データの観測記録の可動部（観測記録の可動部の表）を、分類の平面図の可動部ごとに表示（記録 ID で結合）",
};

export function ObsMoreFields({ p, set }: { p: Panel; set: Set }) {
  const o = p.obs ?? {};
  switch (p.kind) {
    case "obsTrend": {
      const t = o.trend ?? newTrend();
      const put = (patch: Partial<typeof t>) => set({ obs: { ...o, trend: { ...t, ...patch } } });
      return (
        <>
          <FieldRow label="区分" note="地名は地名の列（なければ地名の OBJECTID）、格子は記録の位置で区分。閲覧者もパネルの上で切り替え可能">
            <NativeSelect size="sm" value={t.by} aria-label="区分" onChange={(e) => put({ by: e.target.value as TrendBy })}>
              {TREND_BYS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}ごと</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="マスの幅" note="自動の場合は記録の日時の幅に応じて日・週・月（MIKAGE のダッシュボードと同じ）。直近は上の欄の期間の終了を含むマス">
            <NativeSelect size="sm" value={t.unit} aria-label="マスの幅" onChange={(e) => put({ unit: e.target.value as TrendUnit })}>
              {TREND_UNITS.map(([k, l]) => <NativeSelectOption key={k || "auto"} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="集計の対象">
            <Check checked={t.all} onChange={(v) => put({ all: v })} label="すべての記録を集計">すべての記録（不在・消失・不可も含む。チェックを外すと在の記録のみ）</Check>
          </FieldRow>
        </>
      );
    }
    case "obsUnusual": {
      const u = o.unusual ?? newUnusual();
      const put = (patch: Partial<typeof u>) => set({ obs: { ...o, unusual: { ...u, ...patch } } });
      return (
        <>
          <FieldRow label="通常の判定期間" note="上の欄の期間の終了（なければ現在）までのこの日数の記録から、通常の場所・確認の間隔を判定">
            <NativeSelect size="sm" value={String(u.days)} aria-label="通常の判定に使用する日数" onChange={(e) => put({ days: Number(e.target.value) })}>
              {UNUSUAL_DAYS.map((d) => <NativeSelectOption key={d} value={String(d)}>{d ? `${d} 日` : "記録の最初から"}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="異常とみなす基準" note="通常の範囲・通常の間隔の何倍を超えたら表示するか">
            <NativeSelect size="sm" value={String(u.factor)} aria-label="異常とみなす倍率" onChange={(e) => put({ factor: Number(e.target.value) })}>
              {UNUSUAL_FACTORS.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="場所" note="通常の場所からの距離がこの値未満の場合は対象外">
            <NativeSelect size="sm" value={String(u.km)} aria-label="場所の最小の距離" onChange={(e) => put({ km: Number(e.target.value) })}>
              {UNUSUAL_KM.map((k) => <NativeSelectOption key={k} value={String(k)}>{kmText(k)} より遠い</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="確認なし" note="最後の確認からの日数がこの値未満の場合は対象外">
            <NativeSelect size="sm" value={String(u.gap)} aria-label="確認なしの最小の日数" onChange={(e) => put({ gap: Number(e.target.value) })}>
              {UNUSUAL_GAP_DAYS.map((d) => <NativeSelectOption key={d} value={String(d)}>{d} 日より長い</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
        </>
      );
    }
    case "obsChange": {
      const c = o.change ?? newChange();
      const put = (patch: Partial<typeof c>) => set({ obs: { ...o, change: { ...c, ...patch } } });
      return (
        <>
          <FieldRow label="後の期間" note="上の欄の期間は、期間の切り替えがない場合は 7 日。閲覧者もパネルの上で切り替え可能">
            <NativeSelect size="sm" value={String(c.span)} aria-label="後の期間" onChange={(e) => put({ span: Number(e.target.value) })}>
              {CHANGE_SPANS.map(([k, l]) => <NativeSelectOption key={k} value={String(k)}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="前の期間">
            <NativeSelect size="sm" value={c.back} aria-label="前の期間" onChange={(e) => put({ back: e.target.value as ChangeBack })}>
              {CHANGE_BACKS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
          <FieldRow label="動いた" note="2 つの期間の最後の在の位置がこの距離より離れていれば「動いた」と判定">
            <NativeSelect size="sm" value={String(c.km)} aria-label="動いたとみなす距離" onChange={(e) => put({ km: Number(e.target.value) })}>
              {CHANGE_KM.map((k) => <NativeSelectOption key={k} value={String(k)}>{kmText(k)} より遠い</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
        </>
      );
    }
    case "obsParts": {
      const x = o.parts ?? newParts();
      const put = (patch: Partial<typeof x>) => set({ obs: { ...o, parts: { ...x, ...patch } } });
      return (
        <>
          <FieldRow label="初期の表示方法" note="分類・可動部は閲覧者がパネルの上で選択（初期値は記録が最も多い分類）">
            <NativeSelect size="sm" value={x.view} aria-label="初期の表示方法" onChange={(e) => put({ view: e.target.value as PartsView })}>
              {PARTS_VIEWS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
            <NativeSelect size="sm" value={x.unit} aria-label="状態の推移のマスの幅" onChange={(e) => put({ unit: e.target.value as PartsUnit })}>
              {PARTS_UNITS.map(([k, l]) => <NativeSelectOption key={k} value={k}>推移: {l}ごと</NativeSelectOption>)}
            </NativeSelect>
          </FieldRow>
        </>
      );
    }
    default:
      return null;
  }
}
