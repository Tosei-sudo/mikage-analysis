// チケット 1 件ごとの機密区分とプロジェクトの上限（決まりは QGIS_SKYWATCH の docs/features/tickets.md「機密区分」。下限と上限を守るのは MIKAGE）:
// 印の区分、選ぶ欄。設定ファイルに classification がないか、表に列がなければ何も出ない。
import { computed } from "@preact/signals-react";
import type { ReactNode } from "react";
import { LevelPick as Pick } from "../app/LevelPick";
import { type Level, type Marking, adds, current, findLevel, levelNamed, levelOfTable, levelOfValue, levelOfValues } from "../core/classification";
import type { Project, Row } from "./api";
import * as st from "./state";

const TABLE = "TBL_TICKET";

/** チケットに 1 件ごとの区分があるか・プロジェクトに上限を決められるか。 */
export const leveled = computed(() => Boolean(current.value.levels.length && st.home.value?.levels));
export const capped = computed(() => leveled.value && Boolean(st.home.value?.maxLevels));

const base = (): Marking | null => levelOfTable(current.value, TABLE);
/** チケットの区分（付いていなければ表の区分）。 */
export const levelOfRow = (r: Pick<Row, "level">): Marking | null => (leveled.value ? levelOfValue(TABLE, r.level) : null);
/** 一覧・かんばんの印: 表の区分より高いときだけ。 */
export const markOfRow = (r: Pick<Row, "level">): Marking | null => (r.level && leveled.value && adds(levelNamed(current.value, r.level), base()) ? levelOfRow(r) : null);
/** 何件かを重ねた区分（保存・コピーの印と、画面の帯）。 */
export const levelOfRows = (rows: Iterable<Pick<Row, "level">>): Marking | null => levelOfValues(TABLE, new Set([...rows].map((r) => r.level ?? "")));

/** プロジェクトの上限のレベル（なければ null。表の区分より低い上限は、表の区分）。 */
export function capOf(p: Project | undefined): Level | null {
  const top = capped.value && p?.maxLevel ? findLevel(current.value, p.maxLevel) : null;
  const least = base()?.level;
  return top && least && least.rank > top.rank ? least : top;
}
/** 上限に選べるレベル（表の区分から上）。 */
export const capChoices = (): Level[] => current.value.levels.filter((x) => x.rank >= (base()?.rank ?? 0));

/** 機密区分を選ぶ欄（app/LevelPick.tsx）: 親チケットの区分（floor）から、プロジェクトの上限まで。 */
export function LevelPick({ project, floor = "", ...rest }: { value: string; floor?: string; project?: Project; onChange: (v: string) => void; disabled?: boolean; children?: ReactNode; className?: string }) {
  return <Pick table={TABLE} floor={floor} floorWord={floor ? "表と親チケット" : "表"} top={capOf(project)} {...rest} />;
}

/** 上限の言い方（「秘密まで」）。 */
export const capWord = (p: Project | undefined): string => { const x = capOf(p); return x ? `${x.name}まで` : ""; };
