// 失敗の原因の推定: MIKAGE の監査ログの理由と、突き合わせたサーバーの行の文から（データベースの番号 ORA-…、よくある ArcGIS Server の
// 文、MIKAGE のエラーコード）。番号の文は日本語・英語のどちらでも番号で見分ける。推定であって、決めつけではない。DOM なし。
import type { Line, Refused } from "./model";

export interface Cause {
  /** まとめるための名前（ORA-01438・E305 など）。 */
  id: string;
  title: string;
  why: string;
  remedy: string;
  /** 列を名指しできるとき（ORA-12899・ORA-01400）。 */
  column?: string;
  /** 送った数値・文字数のどれを疑うか。 */
  look?: "numbers" | "chars";
}

interface Rule { id: string; test: RegExp; title: string; why: string; remedy: string; look?: Cause["look"] }

const ora = (...n: string[]) => new RegExp(`ORA-0*(?:${n.map((x) => x.replace(/^0+/, "")).join("|")})(?!\\d)`, "i");

/** 上から順に、最初に合ったもの（データベースの番号は具体的なので先）。 */
export const RULES: Rule[] = [
  { id: "ORA-01438", test: ora("01438"), look: "numbers", title: "数値が列の桁数を超過",
    why: "データベースの数値の列の整数の桁（精度 − スケール）より大きい値を保存しようとして拒否。画像の範囲内の正しい値でも、列の桁数が小さいと発生。",
    remedy: "「断られた行の数値」で整数の桁が大きい列から、データベースの列の桁数（精度・スケール）を確認し、足りない列を桁の足りる列（NUMBER(38,8)）に作り直す。確認の SQL と手順は、MIKAGE の docs/arcgis-setup.md「数値の桁数を広げる」。直したあと、送信待ちから送り直す。" },
  { id: "ORA-12899", test: ora("12899"), look: "chars", title: "文字が列の長さを超過",
    why: "文字の列の長さより長い文を保存しようとして拒否。日本語は 1 文字が 3 バイトになり、列の長さがバイト数のときは文字数より早く超過。",
    remedy: "文を短くして保存し直す。続くときは、列の長さを MIKAGE の表の定義に合わせる。" },
  { id: "ORA-01461", test: ora("01461", "01704"), look: "chars", title: "文が長すぎて保存不可",
    why: "4000 バイトを超える文を、短い文の列に保存しようとして拒否。", remedy: "文を短くして保存し直す。" },
  { id: "ORA-01400", test: ora("01400", "01407"), title: "必須の列が空",
    why: "空にできない列に値なしで保存しようとして拒否。", remedy: "列の「NULL を許可」を MIKAGE の表の定義と比べる。MIKAGE が書かない列なら、NULL を許可するか既定値を付ける。" },
  { id: "ORA-00001", test: ora("00001"), title: "一意の決まりに違反（同じ値の行あり）",
    why: "重複を許さない索引の列に、すでにある値を保存しようとして拒否。同じ保存の二重の送信でも発生。", remedy: "「最新を取得」で、同じ記録がすでに保存されていないかを確認。" },
  { id: "ORA-01722", test: ora("01722", "01858", "01861", "01843", "01847", "01830"), title: "値の形が列の型と不一致",
    why: "数値・日付の列に、読み取れない形の値を保存（または条件に指定）して拒否。", remedy: "列の型を MIKAGE の表の定義と比べる。" },
  { id: "ORA-02291", test: ora("02291", "02292", "02290"), title: "表の間の決まり（制約）に違反",
    why: "データベースの制約（外部キー・チェック）に合わない保存・削除を拒否。", remedy: "データベースに足した制約を確認。" },
  { id: "ORA-20000", test: /ORA-20\d{3}(?!\d)/i, title: "データベースのトリガーが拒否",
    why: "データベースやジオデータベースに足したトリガー・手続きが、独自の理由で拒否。", remedy: "番号のあとの文の内容を、データベースの管理者に確認。" },
  { id: "ORA-00054", test: ora("00054", "00060", "04021"), title: "ほかの処理がロック中",
    why: "同じ行か表を、ほかの処理（スキーマの変更・まとめての更新など）が使用中。", remedy: "少し待って保存し直す。続くときは、ArcGIS Pro・Python で開いたままの表を確認。" },
  { id: "ORA-01653", test: ora("01653", "01654", "01652", "01536", "01688", "01691"), title: "データベースの空き容量が不足",
    why: "表領域の空きか、利用者に割り当てた容量が不足。", remedy: "データベースの管理者に、表領域の拡張か割り当ての追加を依頼。" },
  { id: "ORA-28001", test: ora("28001", "28000", "01017"), title: "データベースの接続の利用者が使用不可",
    why: "ArcGIS Server がデータベースにつなぐ利用者のパスワードの期限切れ・ロック・変更。", remedy: "データベースの利用者を直し、ArcGIS Server のデータストアの接続を更新。" },
  { id: "ORA-01031", test: ora("01031", "00942"), title: "データベースの権限不足（または表なし）",
    why: "ArcGIS Server の接続の利用者に、表を書く権限がないか、表が見えない状態。", remedy: "書き込みの権限を付ける（create_tables.py --grant-edit）。" },
  { id: "ORA-00020", test: ora("00020", "00018", "12516", "12519", "12520"), title: "データベースの接続の数が上限",
    why: "データベースの同時の接続・処理の数が上限。", remedy: "ArcGIS Server のインスタンス数と、データベースの processes・sessions を確認。" },
  { id: "ORA-03113", test: ora("03113", "03114", "03135", "12170", "12541", "12514", "12505", "12154", "12537", "12547", "01033", "01034", "01089", "01012"), title: "データベースに接続不可・切断",
    why: "ArcGIS Server とデータベースの間の接続が切れたか、データベースが停止中。", remedy: "データベースと、間のネットワークの状態を確認。多くは、つながれば送信待ちから送り直し可能。" },
  { id: "ORA", test: /ORA-\d{4,5}/i, title: "データベースのエラー", why: "データベースが処理を拒否。", remedy: "番号をデータベースの管理者に伝えて確認。" },
  { id: "WAIT", test: /(maximum|max)\s+(wait|usage|idle)\s*time|wait\s*time.{0,40}(exceed|expired)|待機時間.{0,20}超/i, title: "サービスの空き待ちで時間切れ",
    why: "サービスのインスタンスがすべて使用中のまま、待つ時間の上限を超過。", remedy: "サービスのインスタンスの最大数と、同じ時刻の混み具合を確認。" },
  { id: "CRASH", test: /(process|instance).{0,80}(crash|terminated|died|stopped unexpectedly)|(crash|terminated).{0,60}(process|instance)|異常終了/i, title: "サービスのプロセスが停止",
    why: "サービスを動かすプロセス（ArcSOC）が途中で終了。", remedy: "同じ時刻のサーバーのログと、メモリの空きを確認。" },
  { id: "LOCK", test: /schema lock|cannot acquire a (schema )?lock|lock request|ロックを取得/i, title: "ほかの処理がロック中",
    why: "ArcGIS の表のロック（スキーマの変更・公開など）。", remedy: "少し待ってやり直す。続くときは、ArcGIS Pro で開いたままの表を確認。" },
  { id: "DBCONN", test: /network i\/o error|sde (error|connection).{0,40}(-10|lost|closed)|failed to connect to (the )?database|DBMS.{0,30}(connection|not available)/i, title: "データベースに接続不可・切断",
    why: "ArcGIS Server とデータベースの間の接続が切断。", remedy: "データベースと、間のネットワークの状態を確認。" },
];

/** 文の中のデータベースの番号（ORA-01438 の形にそろえて）。 */
export const oraIn = (text: string): string => {
  const m = /ORA-(\d{1,5})(?!\d)/i.exec(text);
  return m ? `ORA-${m[1].padStart(5, "0")}` : "";
};

/** ORA-12899・ORA-01400 などの文が名指しする列（"MIKAGE"."TBL_OBSERVATION"."NOTE" → NOTE）。 */
export function columnIn(text: string): { column: string; actual?: number; most?: number } | null {
  const at = text.search(ora("12899", "01400", "01407"));
  if (at < 0) return null;
  const said = text.slice(at, at + 400);
  const m = /"([^"]+)"\."([^"]+)"\."([^"]+)"/.exec(said);
  if (!m) return null;
  const size = /[(（][^()（）\d]*(\d+)[^()（）\d]+(\d+)\s*[)）]/.exec(said.slice(m.index + m[0].length));
  return { column: m[3], ...(size ? { actual: Number(size[1]), most: Number(size[2]) } : {}) };
}

/** MIKAGE のエラーコードの表（MIKAGE の core/errors.py。窓口 mikage/view/logs/start の codes）。 */
export interface CodeText { code: string; text: string; cause: string; remedy: string; admin: string }

/** 同じ文とみなす形（番号・ID・URL の違いは無視）。 */
const shape = (text: string): string => text.replace(/https?:\/\/\S+/g, "URL").replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/gi, "#").replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 100);

/** 失敗の原因。texts: 監査ログの理由と、突き合わせたサーバーの行の文。 */
export function causeOf(line: Line, texts: string[], codes: ReadonlyMap<string, CodeText>): Cause {
  const all = [line.text, ...line.refused.map((r) => r.why), ...texts].filter(Boolean).join("\n");
  const rule = RULES.find((r) => r.test.test(all));
  if (rule) {
    const { test: _test, ...cause } = rule;
    const id = rule.id === "ORA" || rule.id === "ORA-20000" ? oraIn(all) : rule.id;
    const named = columnIn(all);
    return { ...cause, id, ...(named ? { column: named.column } : {}) };
  }
  const known = codes.get(line.code);
  if (known) return { id: known.code, title: known.text, why: known.cause, remedy: known.admin || known.remedy };
  const text = line.text || texts[0] || "";
  return { id: `text:${shape(text)}`, title: text.split("\n")[0].slice(0, 80) || "理由の記載なし", why: "", remedy: "" };
}

// ---- 断られた列の候補 ----------------------------------------------------------------------------------

/** 整数の桁の数（157587.99 → 6、0.5 → 0）。 */
export const wholeDigits = (v: number): number => {
  const w = Math.trunc(Math.abs(v));
  return w === 0 ? 0 : w.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 0 }).length;
};
/** 日時の列の値（1970 年からのミリ秒）と見られるもの。 */
export const looksLikeTime = (v: number): boolean => Number.isInteger(v) && v >= 1e11 && v < 1e13;

export interface Candidate {
  column: string;
  /** いちばん大きい値（文字の列は文字数）と、その整数の桁。 */
  value: number;
  digits: number;
  /** この列に値のあった、断られた行の数。 */
  rows: number;
  /** いちばん疑わしい（整数の桁がいちばん大きい・名指しされた）。 */
  first: boolean;
}

/** 断られた行の列を、疑わしい順に（数値: 整数の桁の大きい順。日時の値は除く。文字: 長い順）。named: サーバーが名指しした列。 */
export function candidates(refused: Refused[], look: "numbers" | "chars", named = ""): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const r of refused) {
    for (const [column, value] of Object.entries(look === "numbers" ? r.columns : r.chars)) {
      if (look === "numbers" && looksLikeTime(value)) continue;
      const kept = found.get(column);
      if (!kept) found.set(column, { column, value, digits: wholeDigits(value), rows: 1, first: false });
      else {
        kept.rows++;
        if (Math.abs(value) > Math.abs(kept.value)) Object.assign(kept, { value, digits: wholeDigits(value) });
      }
    }
  }
  const list = [...found.values()].sort((a, b) => Math.abs(b.value) - Math.abs(a.value) || a.column.localeCompare(b.column));
  const said = list.find((c) => c.column.toUpperCase() === named.toUpperCase());
  if (said) said.first = true;
  else if (look === "numbers") for (const c of list) c.first = c.digits > 0 && c.digits === list[0].digits;
  return said ? [said, ...list.filter((c) => c !== said)] : list;
}
