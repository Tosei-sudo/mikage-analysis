// ダッシュボードの変更履歴の決まり（DOM なし。単体テストが読む）。保存のたびに MIKAGE が 1 版ずつ残す（core/dashboard_revisions.py。
// 表 TBL_DASHBOARD_REVISION。新しい 25 版まで）。何を変えたかは、ここで前の版との差から文にして保存といっしょに渡す。
import { current, labelOf } from "../core/classification";
import { capName } from "../core/limit";
import { DASH_USES, HEIGHT_MODES, KIND_LABEL, type Layout, type Panel, THEMES, layoutValue, parseLayout } from "./model";
import { periodLabel } from "./period";

/** 変更履歴の 1 つの版（構成なし）。 */
export interface Past {
  /** 公開を承認した人（承認してから公開するもの。"" はなし。前の MIKAGE は言わない）。 */
  approved?: string;
  revision: number;
  title: string;
  /** 変更点（1 行に 1 つ）。 */
  changes: string;
  user: string;
  at: number | null;
}

/** 比べる版。 */
export interface Version {
  title: string;
  description: string;
  shared: boolean;
  layout: Layout;
}

/** 文の数と長さの上限（表の CHANGES は 2000 文字）。 */
const MOST = 30;
const LENGTH = 1900;

/** 値を、名前の並び・undefined によらない文字に（同じ中身なら同じ）。 */
function sign(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(sign).join()}]`;
  if (v && typeof v === "object") return `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${k}:${sign(x)}`).join()}}`;
  return JSON.stringify(v) ?? "";
}
/** 同じ中身か（キーの並び・undefined によらない）。 */
export const same = (a: unknown, b: unknown): boolean => sign(a) === sign(b);
const cut = (s: string, most = 40): string => (s.length > most ? `${s.slice(0, most - 1)}…` : s);
const quoted = (names: string[], most = 5): string => names.slice(0, most).map((n) => `「${cut(n)}」`).join("") + (names.length > most ? ` ほか ${names.length - most}` : "");
export const labelIn = (list: readonly (readonly [string, string])[], k: string | undefined): string => (list.find(([x]) => x === (k ?? ""))?.[1] ?? "").split("（")[0];

/** パネルの呼び方（「グラフ「分類ごとの件数」」）。 */
export const nameOf = (p: Panel): string => (p.title.trim() ? `${KIND_LABEL[p.kind]}「${cut(p.title.trim())}」` : `${KIND_LABEL[p.kind]}（題なし）`);

/** パネルの項目 → 変えたものの言葉（ここにないものは「見せ方」）。 */
const ASPECT: Partial<Record<keyof Panel, string>> = {
  lang: "問い", text: "問い", data: "問い", build: "問い", body: "内容", script: "式", rules: "色のルール", look: "見た目", layers: "重ねるレイヤー",
  pick: "押したときの動作", drill: "押したときの動作", through: "押したときの動作", link: "他の選択への反応", compare: "前の期間との比較", tick: "更新の間隔",
  clock: "ページの時刻との連動", clockFrom: "選択した行でページの時刻を変更する設定",
  note: "説明", empty: "行がないときの文字", cross: "集計の設定", facet: "分けて並べる欄",
};
/** パネルの置き方（ほかは中身）。 */
export const PLACE = new Set<string>(["x", "y", "w", "h", "dock", "stack"]);

/** 2 つの版のパネルで違う項目。 */
const differing = (b: Panel, p: Panel): string[] =>
  [...new Set([...Object.keys(b), ...Object.keys(p)])].filter((k) => !same(b[k as keyof Panel], p[k as keyof Panel]))
    // クロス集計表の問いは、決め方から作ったもの
    .filter((k, _i, all) => k !== "text" || !all.includes("cross"));
/** 中身で違うところの言葉（「題・問い・見せ方」）。 */
export const bodyWords = (b: Panel, p: Panel): string =>
  [...new Set(differing(b, p).filter((k) => !PLACE.has(k)).map((k) => (k === "title" ? "題" : k === "kind" ? "種類" : ASPECT[k as keyof Panel] ?? "表示方法")))].join("・");

/** 言わないパネル: skip は中身・追加・削除を、still は位置・大きさを（同時の編集を合わせるとき。merge.ts）。 */
export interface Quiet { skip?: ReadonlySet<string>; still?: ReadonlySet<string> }

function panelChanges(before: Panel[], after: Panel[], { skip, still }: Quiet): string[] {
  const out: string[] = [];
  const was = new Map(before.map((p) => [p.id, p]));
  const now = new Set(after.map((p) => p.id));
  for (const p of after) if (!was.has(p.id) && !skip?.has(p.id)) out.push(`${nameOf(p)}を追加`);
  for (const p of before) if (!now.has(p.id) && !skip?.has(p.id)) out.push(`${nameOf(p)}を削除`);
  const moved: Panel[] = [];
  for (const p of after) {
    const b = was.get(p.id);
    if (!b) continue;
    const keys = differing(b, p);
    if (keys.some((k) => PLACE.has(k)) && !still?.has(p.id)) moved.push(p);
    if (skip?.has(p.id)) continue;
    if (keys.includes("title")) out.push(`${nameOf(b)}の題を「${cut(p.title.trim())}」に変更`);
    if (keys.includes("kind")) out.push(`${nameOf(p)}の種類を${KIND_LABEL[b.kind]}から${KIND_LABEL[p.kind]}に変更`);
    const aspects = [...new Set(keys.filter((k) => !PLACE.has(k) && k !== "title" && k !== "kind").map((k) => ASPECT[k as keyof Panel] ?? "表示方法"))];
    if (aspects.length) out.push(`${nameOf(p)}の${aspects.join("・")}を変更`);
  }
  if (moved.length) out.push(`${moved.length > 2 ? `パネル ${moved.length} 枚` : moved.map(nameOf).join("・")}の位置・大きさを変更`);
  return out;
}

/** 名前のあるもの（データ・指標・条件の組）の追加・削除・変更。 */
function listChanges(what: string, before: { name: string }[] = [], after: { name: string }[] = []): string[] {
  const was = new Map(before.map((x) => [x.name, x]));
  const now = new Set(after.map((x) => x.name));
  const added = after.filter((x) => !was.has(x.name));
  const gone = before.filter((x) => !now.has(x.name));
  const changed = after.filter((x) => was.has(x.name) && !same(was.get(x.name), x));
  return ([[added, "追加"], [gone, "削除"], [changed, "変更"]] as const).flatMap(([list, verb]) => (list.length ? [`${what}${quoted(list.map((x) => x.name))}を${verb}`] : []));
}

interface Defined { name: string; shared?: { id: string } }
/** データ・指標の変更（共通の指標・共通のデータの定義が変わった分は、この保存の変更ではないので数えない）。 */
function definedChanges(what: "データ" | "指標", before: Defined[] = [], after: Defined[] = []): string[] {
  const was = new Map(before.map((x) => [x.name, x]));
  const own = (x: Defined) => (x.shared ? Object.fromEntries(Object.entries(x).filter(([k]) => k === "name" || k === "calc" || k === "reload")) as unknown as Defined : x);
  const common = after.filter((x) => x.shared && was.has(x.name) && was.get(x.name)!.shared?.id !== x.shared.id);
  const added = after.filter((x) => x.shared && !was.has(x.name));
  const rest = (l: Defined[]) => l.filter((x) => !common.some((c) => c.name === x.name) && !added.includes(x)).map(own);
  return [
    ...(added.length ? [`共通の${what}${quoted(added.map((x) => x.name))}を追加`] : []), ...(common.length ? [`${what}${quoted(common.map((x) => x.name))}を共通の${what}に置き換え`] : []),
    ...listChanges(what, rest(before), rest(after)),
  ];
}

/** 構成の項目のうち、下で自分の文にするもの（ほかの項目が違えば「設定を変更」）。 */
const TOLD = new Set<string>(["format", "version", "panels", "data", "links", "params", "refresh", "height", "size", "look", "theme", "splash", "period", "bookmarks", "metrics", "alerts", "timebar", "clockBar", "use", "webMaps", "sky", "level", "cap"]);

/** 同じ書き方にそろえる（表から読んだものと、編集中のもの）。 */
export const even = (l: Layout): Layout => layoutValue(parseLayout(JSON.parse(JSON.stringify(l))));
/** 違いのないときの文。 */
export const NO_CHANGES = "変更なし（保存のみ）";

/** 前の版（なければ新しいダッシュボード）との違いの文。 */
export function describeChanges(before: Version | null, after: Version, quiet: Quiet = {}): string[] {
  if (!before) return ["新しく作成"];
  const a = even(before.layout);
  const b = even(after.layout);
  const out: string[] = [];
  if (before.title !== after.title) out.push(`題名を「${cut(before.title)}」から「${cut(after.title)}」に変更`);
  if (before.description !== after.description) out.push(!before.description ? "説明を追加" : after.description ? "説明を変更" : "説明を削除");
  if (before.shared !== after.shared) out.push(after.shared ? "全員の一覧に表示" : "全員の一覧から外し、自分のみに変更");
  out.push(...panelChanges(a.panels, b.panels, quiet));
  out.push(...definedChanges("データ", a.data, b.data));
  const put = (key: keyof Layout, text: string) => { if (!same(a[key], b[key])) out.push(text); };
  put("links", "データを結合する列を変更");
  const was = new Map(a.params.map((x) => [x.name, x.value]));
  const values = b.params.filter((x) => was.has(x.name) && was.get(x.name) !== x.value);
  if (values.length) out.push(`共通の条件${quoted(values.map((x) => x.name))}の初期値を変更`);
  out.push(...listChanges("条件の組", a.bookmarks, b.bookmarks), ...definedChanges("指標", a.metrics, b.metrics));
  put("alerts", "通知を変更");
  put("period", b.period ? `期間の初期値を「${periodLabel(b.period)}」に変更` : "期間の切り替えを解除");
  put("timebar", a.timebar && b.timebar ? "期間の再生を変更" : b.timebar ? "期間の再生を追加" : "期間の再生を削除");
  put("clockBar", b.clockBar ? "ページの時刻の欄を表示" : "ページの時刻の欄を非表示");
  put("refresh", b.refresh ? `自動更新を ${b.refresh} 分ごとに変更` : "自動更新を解除");
  put("height", `高さを「${labelIn(HEIGHT_MODES, b.height)}」に変更`);
  put("size", "画面の大きさを変更");
  put("look", "画面全体の見た目を変更");
  put("theme", `明るさを「${labelIn(THEMES, b.theme)}」に変更`);
  put("splash", !a.splash ? "開いたときの案内を追加" : b.splash ? "開いたときの案内を変更" : "開いたときの案内を削除");
  put("use", `使い方を「${labelIn(DASH_USES, b.use)}」に変更`);
  put("webMaps", "重ねる Web マップを変更");
  put("sky", "天気アイコンの段を変更");
  put("level", b.level ? `機密区分を「${labelOf(current.value, b.level)}」に変更` : "機密区分を使用する表の区分に変更");
  put("cap", b.cap ? `表示の上限を「${capName(b.cap)}」に変更` : "表示の上限を解除");
  if ([...new Set([...Object.keys(a), ...Object.keys(b)])].some((k) => !TOLD.has(k) && !same(a[k as keyof Layout], b[k as keyof Layout]))) out.push("設定を変更");
  return out.length ? out : [NO_CHANGES];
}

/** 表に入れる変更点（1 行に 1 つ。多すぎる分は「ほか n 件」に）。 */
export function changesText(list: string[]): string {
  const out: string[] = [];
  let length = 0;
  for (const x of list) {
    length += x.length + 1;
    if (out.length >= MOST || length > LENGTH) break;
    out.push(x);
  }
  return [...out, ...(out.length < list.length ? [`ほか ${list.length - out.length} 件`] : [])].join("\n");
}
