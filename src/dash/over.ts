// MIKAGE の部品（入力・表示・基礎情報のカード …）と表示の上限（core/limit.ts）: パネルの問いの外で表を読む部品のうち、上限を超えるものを
// 見せてしまうもの・足りないまま間違ったものを見せるものは、パネルごと出さない。
//
// - このページが読む部品は、読む所で 1 件ずつ除いてある（sql.query の既定）。使う表がどれも上限を超えるときだけ、空のままにせず理由を出す。
// - 台帳をまとめて計算する部品（WHOLE）と MIKAGE に聞く部品は、使う表のどれかが表ごと上限を超えたら出さない（足りない計算・一覧になる）。
// - MIKAGE に聞く部品は、頼みに上限を付け（sentCap）、MIKAGE が 1 件ずつ除く。除けない部品（様子の capped が false。古い MIKAGE も）は、使う表に
//   1 件ごとの区分があれば出さない。
// DOM なし（開いているダッシュボードのパネルは used.ts の panelOver）。
import { type TableLike, levelTable, rowLevelColumns } from "../core/classification";
import { type Limit, nameOver, overText, tableOver } from "../core/limit";
import SCHEMA from "../schema/mikage-schema.json";
import { FOUND, LINKED, partTables } from "./impact-parts";
import type { Panel } from "./model";
import { viewPart } from "./views";

/** 1 件ごとに除けない部品を、上限のあるダッシュボードで出さない理由。 */
export const NOT_CAPPED = "1 件ごとに除けない部品のため、表示の上限のあるダッシュボードでは表示なし";

/** 表の題名（TBL_… → 観測記録）。 */
export const TITLES = SCHEMA.tables as unknown as Record<string, { title: string }>;
type Listed = TableLike & { title?: string };

/** 台帳を自分で読んで、まとめて計算する表示の部品（plan-data.ts）。 */
const WHOLE = ["limit_sim", "hard_requests"];
/** 紐付ける相手の表は、行をほかのパネルから受け取るだけの部品（相手の表が上限を超えても、部品は使える）。 */
const LINKING = ["reference", "events"];
/** 表が上限を超えたら、その表の分だけ出さない部品（出さないのは MIKAGE）。 */
const APART: Record<string, string[]> = { obs_new: FOUND };

/** 部品が中で使う表（種類）のうち、どの行も上限を超えるもの。同じ種類の表がいくつもあれば、すべてが超えるときだけ。 */
export function kindsOver(x: Limit, kinds: string[], tables: readonly Listed[]): string[] {
  return kinds.filter((kind) => {
    const mine = tables.filter((t) => levelTable(t) === kind);
    return mine.length ? mine.every((t) => tableOver(x, t)) : nameOver(x, kind);
  });
}

/** この種類の表に、上限を超えるものが混ざりうるか（1 件ごとの区分・同じ種類の表の 1 つだけが超える）。 */
const mixed = (x: Limit, kinds: string[], tables: readonly Listed[]): boolean =>
  tables.some((t) => kinds.includes(levelTable(t)) && (rowLevelColumns(t).length > 0 || tableOver(x, t)));

/**
 * 表示の上限のために、このパネルの部品を出せない理由（"" は出せる）。state: MIKAGE に聞く部品の様子（聞く前は undefined）。
 * naming: 表の名前も言うか（編集する人にだけ）。データの行を見せるパネルは、答えが言う（ui/sql/state.ts の Answer.over）。
 */
export function overReason(p: Panel, x: Limit | null, tables: readonly Listed[], state?: { capped?: boolean }, naming = false): string {
  if (!x || x.all || !(p.kind === "input" || p.kind === "view" || p.kind === "masterCard" || p.kind === "selector")) return "";
  const id = p.kind === "input" ? p.input?.part ?? "" : p.kind === "view" ? p.view?.part ?? "" : "";
  const asks = p.kind === "input" || Boolean(p.kind === "view" && viewPart(id)?.mikage);
  const kinds = partTables(p)[1].filter((k) => !(p.kind === "input" && (LINKING.includes(id) && LINKED.includes(k) || APART[id]?.includes(k))));
  if (!kinds.length) return "";
  const over = kindsOver(x, kinds, tables);
  if (asks || WHOLE.includes(id) ? over.length : over.length === kinds.length) {
    return overText(x) + (naming && !x.problem ? `（${over.map((k) => TITLES[k]?.title ?? k).join("・")}）` : "");
  }
  return state && !state.capped && mixed(x, kinds, tables) ? NOT_CAPPED : "";
}
