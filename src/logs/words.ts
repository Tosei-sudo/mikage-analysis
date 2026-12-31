// ログ分析の画面・CSV・詳細のコピーに出す言葉。DOM なし。
import { ACTIONS as SAVED } from "../core/audit";
import { timeText, valueText } from "../core/zone";
import { candidates, type Candidate } from "./causes";
import type { Failure, Group } from "./match";
import type { Level, Line } from "./model";

/** 監査ログの種類（MIKAGE の core/audit.py の KINDS と同じ順）。 */
const KINDS: Record<string, string> = {
  session: "起動・終了", config: "設定ファイル", edit: "保存", offline: "送信待ち", open: "画像を開く", export: "ファイル出力", copy: "コピー", mail: "メール",
  receive: "外部からの図形", command: "ミカゲと話す（操作）", chat: "ミカゲと話す（質問）", error: "エラー",
};
/** ページ（統合データ分析）のエラーと操作（core/web-log.ts）。 */
const WEB_ERRORS: Record<string, string> = { "web-read": "サーバーの読み込み", "web-shown": "画面の通知", "web-script": "プログラム", "web-window": "MIKAGE への要求" };
const WEB_DID: Record<string, string> = { "web-dashboard": "ダッシュボードを開く", "web-publish": "Web ツールの公開", "web-daily": "日次の計算" };
const ACTIONS: Record<string, string> = {
  ...SAVED, ...WEB_ERRORS,
  add: "追加", update: "更新", delete: "削除", log: "ログメッセージ", python: "Python", task: "バックグラウンド処理", message: "メッセージバー", "file-save": "ファイルに保存",
  config: "設定ファイル", save: "QGIS の編集",
  start: "起動", end: "終了", clock: "時計の差", image: "", "image-folder": "フォルダ", "external-app": "外部アプリ", keep: "保持", discard: "破棄",
};
/** 何をした行か（保存（追加）・エラー（メッセージバー）・サーバーのログの出どころ）。 */
export function whatOf(l: Line): string {
  if (l.side === "server") return l.kind || "ArcGIS Server";
  if ((l.kind === "open" || l.kind === "edit") && WEB_DID[l.action]) return WEB_DID[l.action];
  const kind = KINDS[l.kind] ?? l.kind;
  const action = ACTIONS[l.action] ?? l.action;
  return action ? `${kind}（${action}）` : kind;
}
export const LEVEL_WORD: Record<Level, string> = { error: "エラー", warn: "警告", info: "情報" };
/** 出どころ（Web: 統合データ分析のブラウザ）。 */
export const sideWord = (l: Line): string => (l.side === "server" ? "サーバー" : l.web ? "Web" : "MIKAGE");
/** ページのどこで（「画面 ▸ パネル」。なければ ""）。 */
export const placeWord = (l: Line): string => [l.screen, l.panels.join("、")].filter(Boolean).join(" ▸ ");

/** 時刻をミリ秒まで（時計の差を直したあとの、この PC の時刻）。 */
export const exact = (ms: number): string => `${valueText(ms)}.${String(((ms % 1000) + 1000) % 1000).padStart(3, "0")}`;
/** 一覧の時刻（MM-DD HH:MM:SS.s）。 */
export const short = (ms: number): string => exact(ms).slice(5, -2);

/** 値の見せ方（大きな整数も桁を略さない）。 */
export const numberText = (v: number): string => v.toLocaleString("ja-JP", { maximumFractionDigits: 8 });
export const candidateText = (c: Candidate, look: "numbers" | "chars"): string =>
  (look === "numbers" ? `${numberText(c.value)}（整数 ${c.digits} 桁）` : `${c.value.toLocaleString("ja-JP")} 文字`);

export const candidatesOf = (f: Failure): Candidate[] => candidates(f.line.refused, f.cause.look ?? "numbers", f.cause.column);

/** まとめの始めと終わり（MM-DD HH:MM 〜 HH:MM。同じ日の終わりは時刻だけ、同じ分なら 1 つ）。 */
export function spanText(g: Group): string {
  const [a, b] = [timeText(g.first), timeText(g.last)];
  return a === b ? a.slice(5) : `${a.slice(5)} 〜 ${a.slice(0, 10) === b.slice(0, 10) ? b.slice(11) : b.slice(5)}`;
}
/** まとめ・失敗の印（データベースの番号と MIKAGE のエラーコードだけ。規則の名前は出さない）。 */
export const badgeOf = (c: { id: string }): string => (/^(ORA-\d+|E\d{3})$/.test(c.id) ? c.id : "");

/** 「詳細をコピー」の文（問い合わせにそのまま貼れる形）。 */
export function detailText(f: Failure, g: Group | null): string {
  const l = f.line;
  const out = [`【${badgeOf(f.cause) ? `${badgeOf(f.cause)} ` : ""}${f.cause.title}】`, `時刻: ${exact(l.at)}${l.sure ? "" : "（時計の差が不明で未補正）"}`,
    `利用者: ${l.user || "不明"}（${l.from || "不明"}）`, `操作: ${whatOf(l)}${l.rows ? ` ${l.rows} 件` : ""}`, `表: ${f.table || "不明"}`];
  if (l.web) out.push(`出力元: Web（統合データ分析）${placeWord(l) ? ` ${placeWord(l)}` : ""}`);
  if (l.url) out.push(`場所: ${l.url}`);
  if (l.ms !== null) out.push(`所要時間: ${(l.ms / 1000).toFixed(2)} 秒`);
  if (l.text) out.push(`理由: ${l.text}`);
  if (f.cause.why) out.push(`原因（推定）: ${f.cause.why}`);
  if (f.cause.remedy) out.push(`対処: ${f.cause.remedy}`);
  const list = candidatesOf(f);
  if (list.length) {
    out.push("", f.cause.look === "chars" ? "送信した文字数（多い順）:" : "送信した数値（大きい順）:");
    out.push(...list.map((c) => `  ${c.first ? "→" : "  "} ${c.column} = ${candidateText(c, f.cause.look ?? "numbers")}`));
  }
  if (f.server.length) {
    out.push("", `ArcGIS Server のログ（${f.because.join("・")}）:`);
    out.push(...f.server.map((s) => `  ${exact(s.at)}${s.at === s.raw ? "" : `（サーバーの時刻 ${exact(s.raw)}）`} ${LEVEL_WORD[s.level]} ${s.code} ${s.kind} ${s.text}`));
  }
  if (l.trace) out.push("", l.trace);
  if (g && g.times > 1) out.push("", `同じ原因: ${g.times} 回（${spanText(g)}、${g.people.length} 人）`);
  return out.join("\n");
}
