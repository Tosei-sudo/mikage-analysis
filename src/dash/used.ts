// ダッシュボードが使う表と機密区分: 読んだ答えに付いたもの（1 件ごとの区分も見る。ui/sql/state.ts の Answer.used）。まだ読んでいない
// もの・一覧のダッシュボードは、問いに出る表と MIKAGE の部品が中で使う表（impact-parts.ts）から。作成者は区分を上げることができる
// （下げることはできない）。画面の帯・題と一覧の印・保存するものに付く。
import { computed, signal } from "@preact/signals-react";
import { servedByMikage } from "../core/mikage";
import { type Level, NOTHING, type Used, current, highest, levelNamed, levelOf, shown, usedAll, usedTables } from "../core/classification";
import type { Source } from "../export/save";
import SCHEMA from "../schema/mikage-schema.json";
import { referenced } from "../sql/text";
import * as sql from "../ui/sql/state";
import * as api from "./api";
import { partTables } from "./impact-parts";
import { type DataDef, type Layout, type Panel, withLayers } from "./model";
import * as st from "./state";

/** 問い → 表の名前（表の一覧が変わるまで覚える）。 */
let known: { of: unknown; names: Map<string, string[]> } = { of: null, names: new Map() };
function namesIn(x: Pick<DataDef, "lang" | "text">): string[] {
  const of = sql.tables.value;
  if (known.of !== of) known = { of, names: new Map() };
  const key = `${x.lang}|${x.text}`;
  let out = known.names.get(key);
  if (!out) known.names.set(key, (out = sql.tablesIn(x.lang, x.text).map((t) => t.name)));
  return out;
}

/** 問いに出る表（読む前）。 */
const asked = (x: Pick<DataDef, "lang" | "text">): Used => usedTables(namesIn(x));

/** パネル（重ねた地図のレイヤーも）が使う表。data: データの使う表、own: 自分の問いのパネルの使う表。 */
function usedBy(p: Panel, data: DataDef[], dataUsed: (d: DataDef) => Used, own: (p: Panel) => Used): Used {
  const names = data.map((d) => d.name);
  return usedAll([usedTables(partTables(p)[1]), ...withLayers([p]).flatMap((x) => {
    if (!x.data) return [own(x)];
    const mine = new Set([x.data, ...(x.text ? referenced(x.text, names) : [])]);
    return data.filter((d) => mine.has(d.name)).map(dataUsed);
  })]);
}

/** 構成だけから（一覧の印）。 */
export const levelOfLayout = (l: Layout): Level | null =>
  highest([levelOf(usedAll([...l.data.map(asked), ...l.panels.map((p) => usedBy(p, [], () => NOTHING, asked))])), raisedBy(l)]);

/** 作成者が上げた区分（上げていなければ null）。 */
const raisedBy = (l: Pick<Layout, "level">): Level | null => levelNamed(current.value, l.level);

const dataUsed = (d: DataDef): Used => st.dataResults.value[d.name]?.used ?? asked(d);
const ownUsed = (p: Panel): Used => st.results.value[p.id]?.answer?.used ?? asked(p);

/** 開いているダッシュボードのパネルが使う表と機密区分。 */
export const usedOfPanel = (p: Panel): Used => usedBy(p, st.layout.value.data, dataUsed, ownUsed);

/** 開いているダッシュボードが使う表と機密区分（どのパネルも使わないデータも）。 */
export const boardUsed = computed<Used>(() => usedAll([...st.layout.value.data.map(dataUsed), ...st.layout.value.panels.map(usedOfPanel)]));
export const boardRaised = computed(() => raisedBy(st.layout.value));
/** 使う表だけから決まる区分（作成者はこれより上げるだけ）。 */
export const boardOwnLevel = computed(() => levelOf(boardUsed.value));
export const boardLevel = computed(() => highest([boardOwnLevel.value, boardRaised.value]));

const TITLES = SCHEMA.tables as unknown as Record<string, { title: string }>;
/** どの表でその区分になったか（高い区分から。表は題名で）。 */
export const boardReasons = computed<[Level, string[]][]>(() => {
  const title = (name: string) => sql.tables.value.find((t) => t.name === name)?.title || TITLES[name]?.title || name;
  const out = new Map<Level, string[]>();
  for (const [name, x] of boardUsed.value) if (x) out.set(x, [...(out.get(x) ?? []), title(name)]);
  return [...out].sort((a, b) => b[0].rank - a[0].rank);
});

/** ダッシュボード全体・パネル 1 つを保存・コピーするとき。 */
export const boardSource = (): Source => ({ what: "web-dashboard", used: boardUsed.peek(), raised: boardRaised.peek() });
export const panelSource = (p: Panel, count?: number): Source => ({ what: "web-dashboard", used: usedOfPanel(p), raised: boardRaised.peek(), count });
/** データの記録を保存するとき。 */
export function dataSource(name: string, count?: number): Source {
  const d = st.layout.peek().data.find((x) => x.name === name);
  return { what: "web-dashboard", used: d ? dataUsed(d) : NOTHING, raised: boardRaised.peek(), count };
}

// ---- 一覧の印 ------------------------------------------------------------------------------------------

/** 一覧のダッシュボードの区分（ID → 区分。区分の設定がない・MIKAGE から開いていないときは空のまま）。 */
export const listLevels = signal<ReadonlyMap<string, Level | null>>(new Map());

/** 一覧を読んだあとに、構成を聞いて区分を決める（聞けなければ印なし。一覧はそのまま使える）。 */
export async function readListLevels(): Promise<void> {
  if (!servedByMikage() || !current.peek().levels.some(shown)) {
    listLevels.value = new Map();
    return;
  }
  try {
    const boards = await api.layouts();
    listLevels.value = new Map(boards.map((b) => [b.id, levelOfLayout(b.layout)]));
  } catch { /* 前の版の MIKAGE・読めない: 印なし */ }
}
