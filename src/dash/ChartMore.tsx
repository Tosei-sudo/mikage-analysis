// パネルの編集の、グラフの足した形（タイムライン・サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー）の欄。
// データから作るときは記録をそのまま渡し（build.records）、列はグラフの決め方（chart の x・ys・color・levels）に持つ。
import type { NoteChart } from "../notes/note";
import { MORE_HINT, MoreColumns } from "../ui/sql/ChartMoreFields";
import { dropGantt, isMoreKind, switchKind } from "../ui/sql/chart-more";
import type { ChartKind } from "../ui/sql/chart-model";
import { Note } from "@/components/app";

type Kind = "number" | "date" | "text" | undefined;

/** 形を切り替える（名前の決め方。足した形で今の列が合わなければ、合う列の見当に）。 */
export function switchNoteKind(now: NoteChart, kind: ChartKind, columns: string[], kindOf: (c: string) => Kind): NoteChart {
  const chart = dropGantt(now, kind);
  if (!isMoreKind(kind) || !columns.length) return { ...chart, kind };
  const at = (n: string) => (n ? columns.indexOf(n) : -1);
  const name = (i: number) => (i >= 0 && i < columns.length ? columns[i] : "");
  const idx = { kind: chart.kind, x: at(chart.x), ys: chart.ys.map(at), color: at(chart.color), levels: (chart.levels ?? []).map(at).filter((i) => i >= 0) };
  const s = switchKind(idx, kind, columns.map((c) => kindOf(c) ?? "text"));
  const levels = (s.levels ?? []).map(name).filter(Boolean);
  const { levels: _old, ...rest } = chart;
  // タイムラインの値の列は位置で決まる（終わりなしのまま進捗の列、など）ので詰めない
  return { ...rest, kind, x: name(s.x), ys: s.ys.map(name).filter((y, k) => y || k === 0 || kind === "timeline"), color: name(s.color), ...(levels.length ? { levels } : {}) };
}

/** 足した形の列の欄（「グラフ」の行の中）。 */
export function MoreChartFields({ chart, columns, kindOf, onChange }: { chart: NoteChart; columns: string[]; kindOf: (c: string) => Kind; onChange: (c: NoteChart) => void }) {
  if (!isMoreKind(chart.kind)) return null;
  const kind = chart.kind;
  return (
    <>
      <MoreColumns kind={kind} columns={columns} kindOf={kindOf} value={{ x: chart.x, ys: chart.ys, color: chart.color, levels: chart.levels ?? [] }}
        onChange={(v) => {
          const levels = v.levels.filter(Boolean);
          const { levels: _old, ...rest } = chart;
          onChange({ ...rest, x: v.x, ys: v.ys, color: v.color, ...(levels.length ? { levels } : {}) });
        }} />
      <Note className="w-full">{MORE_HINT[kind]}</Note>
    </>
  );
}
