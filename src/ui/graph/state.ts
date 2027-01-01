// ネットワーク図の画面の状態（React の部品が読む signal）。図そのもの（点・線・位置）は core/data.ts の S。
import { batch, signal } from "@preact/signals-react";
import type { GraphNode } from "../../core/data";
import { shown } from "../../core/web-log";

/** 凡例・右の欄・下の情報を描き直す合図（S が変わったら ui.ts が上げる）。 */
export const graphTick = signal(0);
/** 上の欄: 読み方と、その値（core/data.ts が読む）。 */
export const mode = signal<"start" | "all">("start");
export const steps = signal("2");
export const period = signal("30");
export const cap = signal("5000");
export const byKind = signal(false);
/** 読み込みの途中の知らせ（図の上のまん中）。 */
export const progressText = signal("");
/** 設定ファイルの名前（上）。 */
export const fileName = signal("設定ファイルが未選択");
/** 設定ファイルを読んだか（探す・読み込む・サインインを使えるように）。 */
export const configReady = signal(false);
/** MIKAGE から開いたか（設定ファイルを選ぶ・サインインのボタンは出さない）。 */
export const fromMikage = signal(false);
/** サインインの状態（MIKAGE なしのとき、上の右）。 */
export const signState = signal("");
/** はじめの画面の代わりに出す説明（MIKAGE から開いたとき）。 */
export const welcomeNote = signal<{ title: string; help?: string } | null>(null);
/** 起点の検索: 入れた文字・結果（null は探している途中）・矢印キーで選んでいる行・出しているか。 */
export const search = signal({ text: "", hits: [] as GraphNode[] | null, cur: -1, open: false });
/** 右下の知らせ。 */
export interface StatusMessage { id: number; msg: string; level: "ok" | "warn" | "bad" }
export const statusList = signal<StatusMessage[]>([]);

let statusId = 0;
/** 右下に知らせを出す（bad と sticky は閉じるまで）。 */
export function pushStatus(msg: string, level: StatusMessage["level"] = "ok", sticky = false): void {
  if (level === "bad") shown(msg);
  const id = ++statusId;
  statusList.value = [...statusList.value, { id, msg, level }].slice(-4);
  if (!sticky && level !== "bad") setTimeout(() => closeStatus(id), level === "warn" ? 9000 : 4500);
}
export function closeStatus(id: number): void {
  statusList.value = statusList.value.filter((m) => m.id !== id);
}

/** 図の欄を描き直す。 */
export function redrawPanels(): void {
  batch(() => { graphTick.value++; });
}
/** 新着画像の画面を一度でも出したか（はじめて出すときに作る）。 */
export const feedShown = signal(false);
/** 空間 ETL をメニューに出すか（MIKAGE の設定 mikage/config の etl: MIKAGE に空間 ETL の窓口がある）。 */
export const etlOn = signal(false);
/** 空間 ETL の画面を一度でも出したか（はじめて出すときに作る）。 */
export const etlShown = signal(false);
/** ログ分析をメニューに出すか（MIKAGE の設定 mikage/config の logs: ポータルの「開発者グループ」の人が開いた）。 */
export const logsOn = signal(false);
/** ログ分析の画面を一度でも出したか。 */
export const logsShown = signal(false);
/** チケットをメニューに出すか（MIKAGE の設定 mikage/config の tickets: 設定ファイルに tickets がある）。 */
export const ticketsOn = signal(false);
/** チケットの画面を一度でも出したか。 */
export const ticketsShown = signal(false);
/** ナレッジをメニューに出すか（MIKAGE の設定 mikage/config の knowledge: 設定ファイルに knowledge がある）。 */
export const knowledgeOn = signal(false);
/** ナレッジの画面を一度でも出したか。 */
export const knowledgeShown = signal(false);
/** データ管理をメニューに出すか（MIKAGE の設定 mikage/config の dataManage: 設定ファイルに dataChanges があり、分類体系を編集できる管理者）。 */
export const manageOn = signal(false);
/** データ管理の画面を作ったか（はじめて開いたときに作る）。 */
export const manageShown = signal(false);
/** 外形の入力をメニューに出すか（MIKAGE の設定 mikage/config の outline）。 */
export const outlineOn = signal(false);
/** 外形の入力の画面を一度でも出したか。 */
export const outlineShown = signal(false);
