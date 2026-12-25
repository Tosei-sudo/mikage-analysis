// ダッシュボードが使う表と機密区分: 読んだ答えに付いたもの（1 件ごとの区分も見る。ui/sql/state.ts の Answer.used）。まだ読んでいない
// もの・一覧のダッシュボードは、問いに出る表と MIKAGE の部品が中で使う表（impact-parts.ts）から。作成者は区分を上げることができる
// （下げることはできない）。画面の帯・題と一覧の印・保存するものに付く。表示の上限（core/limit.ts）のあるダッシュボードでは、残ったものから。
import { computed, effect, signal } from "@preact/signals-react";
import { servedByMikage } from "../core/mikage";
import { type Marking, NOTHING, type Used, current, highest, levelNamed, levelOf, rowLevelColumns, usedAll, usedTables } from "../core/classification";
import { type Limit, clipped, limit, limitOf, noteSatellites, overText, satelliteUsed, tableOver } from "../core/limit";
import type { Source } from "../export/save";
import { quoteName, referenced } from "../sql/text";
import * as sql from "../ui/sql/state";
import * as api from "./api";
import { partTables } from "./impact-parts";
import { type DataDef, type Layout, type Panel, withLayers } from "./model";
import { TITLES, overReason } from "./over";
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

/** 問いに出る表（読む前。over: 表示の上限）。 */
const asked = (x: Pick<DataDef, "lang" | "text">, over: Limit | null): Used => clipped(usedTables(namesIn(x)), over);

const SATELLITES = "TBL_SATELLITE";
/** MIKAGE の部品が中で使う表（衛星は、読んだ衛星ごとの区分も）。 */
function usedInside(p: Panel, over: Limit | null): Used {
  const names = partTables(p)[1];
  return usedAll([clipped(usedTables(names), over), names.includes(SATELLITES) ? satelliteUsed(over) : null]);
}

/** パネル（重ねた地図のレイヤーも）が使う表。data: データの使う表、own: 自分の問いのパネルの使う表。 */
function usedBy(p: Panel, data: DataDef[], over: Limit | null, dataUsed: (d: DataDef) => Used, own: (p: Panel) => Used): Used {
  const names = data.map((d) => d.name);
  return usedAll([usedInside(p, over), ...withLayers([p]).flatMap((x) => {
    if (!x.data) return [own(x)];
    const mine = new Set([x.data, ...(x.text ? referenced(x.text, names) : [])]);
    return data.filter((d) => mine.has(d.name)).map(dataUsed);
  })]);
}

/** 構成だけから（一覧の印）。 */
export function levelOfLayout(l: Layout): Marking | null {
  const over = l.cap ? limitOf(current.value, l.cap) : null;
  const own = (x: Pick<DataDef, "lang" | "text">) => asked(x, over);
  return highest([levelOf(usedAll([...l.data.map(own), ...l.panels.map((p) => usedBy(p, [], over, () => NOTHING, own))])), raisedBy(l)]);
}

/** 作成者が上げた・足した区分（なければ null）。 */
const raisedBy = (l: Pick<Layout, "level">): Marking | null => levelNamed(current.value, l.level);

const dataUsed = (d: DataDef): Used => st.dataResults.value[d.name]?.used ?? asked(d, limit.value);
const ownUsed = (p: Panel): Used => st.results.value[p.id]?.answer?.used ?? asked(p, limit.value);

/** 開いているダッシュボードのパネルが使う表と機密区分。 */
export const usedOfPanel = (p: Panel): Used => usedBy(p, st.layout.value.data, limit.value, dataUsed, ownUsed);

/** 開いているダッシュボードが使う表と機密区分（どのパネルも使わないデータも）。 */
export const boardUsed = computed<Used>(() => usedAll([...st.layout.value.data.map(dataUsed), ...st.layout.value.panels.map(usedOfPanel)]));
export const boardRaised = computed(() => raisedBy(st.layout.value));
/** 使う表だけから決まる区分（作成者はこれより上げる・情報の種類を足すだけ）。 */
export const boardOwnLevel = computed(() => levelOf(boardUsed.value));
export const boardLevel = computed(() => highest([boardOwnLevel.value, boardRaised.value]));

/** どの表でその区分になったか（高い区分から。表は題名で）。 */
export const boardReasons = computed<[Marking, string[]][]>(() => {
  const title = (name: string) => sql.tables.value.find((t) => t.name === name)?.title || TITLES[name]?.title || name;
  const out = new Map<string, [Marking, string[]]>();
  for (const [name, x] of boardUsed.value) if (x) out.set(x.name, [x, [...(out.get(x.name)?.[1] ?? []), title(name)]]);
  return [...out.values()].sort((a, b) => b[0].rank - a[0].rank);
});

/** 開いているダッシュボードが読む表（設定ファイルにあるもの。部品が中で使う表は種類で）。 */
export const boardTables = computed(() => {
  const kinds = new Set(st.layout.value.panels.flatMap((p) => partTables(p)[1]));
  return sql.tables.value.filter((t) => boardUsed.value.has(t.name) || kinds.has(t.kind));
});

/** 開いているダッシュボードのパネルを、表示の上限のために出せない理由（"" は出せる）。データの行のパネルは、読む表がどれも上限を超えるとき。 */
export function panelOver(p: Panel, r: st.PanelResult | undefined, state?: { capped?: boolean }): string {
  const x = limit.value;
  if (!x) return "";
  const why = overReason(p, x, sql.tables.value, state, st.editing.value);
  if (why || p.kind === "input" || p.kind === "view") return why;
  return (p.data ? st.dataResults.value[p.data]?.over : r?.answer?.over)?.all ? overText(x) : "";
}

/** この上限にすると「表示なし」になるパネルか（決める前に、編集する人に見せる）。 */
export function hiddenUnder(x: Limit, p: Panel, state?: { capped?: boolean }): boolean {
  if (overReason(p, x, sql.tables.value, state)) return true;
  if (x.all || p.kind === "input" || p.kind === "view") return false;
  const names = namesIn(st.layout.value.data.find((d) => d.name === p.data) ?? p);
  return names.length > 0 && names.every((name) => sql.tables.value.some((t) => t.name === name && tableOver(x, t)));
}

/** 衛星ごとの区分を聞いた表の一覧（設定ファイルを開き直したら聞き直す）。 */
let satellitesOf: unknown = null;
effect(() => {
  const tables = sql.tables.value;
  if (satellitesOf === tables || !st.layout.value.panels.some((p) => partTables(p)[1].includes(SATELLITES))) return;
  satellitesOf = tables;
  void (async () => {
    for (const t of tables) {
      const columns = t.kind === SATELLITES ? rowLevelColumns(t) : [];
      if (!columns.length) continue;
      const a = await sql.query("sql", `SELECT DISTINCT ${columns.map(quoteName).join(", ")} FROM ${quoteName(t.name)}`, {}, { force: true, over: null });
      if (sql.tables.peek() === tables) noteSatellites(t, a.columns.map((name) => ({ name })), a.rows, true);
    }
  })().catch(() => { satellitesOf = null; }); // 読めなければ表の区分のまま（部品が理由を出す）。次に開いたときに聞き直す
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
export const listLevels = signal<ReadonlyMap<string, Marking | null>>(new Map());

/** 一覧を読んだあとに、構成を聞いて区分を決める（聞けなければ印なし。一覧はそのまま使える）。 */
export async function readListLevels(): Promise<void> {
  if (!servedByMikage() || !current.peek().levels.some((x) => x.mark)) {
    listLevels.value = new Map();
    return;
  }
  try {
    const boards = await api.layouts();
    listLevels.value = new Map(boards.map((b) => [b.id, levelOfLayout(b.layout)]));
  } catch { /* 前の版の MIKAGE・読めない: 印なし */ }
}
