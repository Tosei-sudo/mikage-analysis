// ダッシュボードの画面の状態（signal）と、どこからも使う小さなもの。ここが土台で、このフォルダーのほかのファイルを読まない。
import { computed, signal } from "@preact/signals-react";
import { modal, status } from "../../core/esri";
import { el } from "../../core/util";
import type { Span } from "../../sql/narrow";
import * as sql from "../../ui/sql/state";
import { currentView } from "../../ui/views";
import * as api from "../api";
import type { Box } from "../aoi";
import type { Selection } from "../link";
import { selectsAll } from "../../sql/text";
import { type Bookmark, type DashItem, type Layout, type Panel, type PanelKind, hashOf, newLayout, paramsOf, parseHash, MAPS, withLayers } from "../model";
import type { Past, Version } from "../revisions";
import { canSave } from "../sharing";
import { homeId } from "../review";
import { isPeriod } from "../period";
import type { DrillStep } from "../drill";
import type { CompareHow, Shift } from "../compare";
import { aoiParams, usesAoi } from "../../sql/aoi";

export interface PanelResult {
  state: "running" | "done" | "error" | "many";
  /** 問いの答え（式の transform のあと）。 */
  answer?: sql.Answer;
  error?: string;
  /** 読み込みが多いときの要求の見込み。 */
  requests?: number;
  /** 式の誤り（答えは式の前のまま出す）。 */
  scriptError?: string;
  /** データのパネル: 全体（ほかの選択で絞り込んだときの、絞る前の答え）。 */
  base?: sql.Answer;
  /** データのパネル: 印を付ける行（自分の選択・強調）。 */
  marked?: Set<number>;
  /** データのパネル: 行を見分ける列（選べる列。空なら選べない）。 */
  dims?: string[];
  /** 前の期間と比べる: 前の期間の答え（期間なしのときは why）。 */
  prev?: { how: CompareHow; range: [string, string]; shift: Shift; answer: sql.Answer } | { how: CompareHow; why: string };
}

export interface DataResult {
  state: "running" | "done" | "error" | "many";
  rows?: number;
  columns?: string[];
  error?: string;
  requests?: number;
  cut?: boolean;
  /** 計算する列を足せなかった理由。 */
  problems?: string[];
  /** 画像カタログを範囲を決めて読んだとき、その範囲（なければすべて読んだ）。 */
  span?: Span;
  /** 読んだ表と機密区分（読み直している間は前のもの）。 */
  used?: sql.Answer["used"];
  /** 表示の上限を超えるため、表ごと読まなかった表。 */
  over?: sql.Answer["over"];
}

/** 確かめる（はい: true）。 */
export async function sure(title: string, text: string, ok: string, danger = false): Promise<boolean> {
  return Boolean(await modal(title, [el("p", { text })], [{ label: "取消", value: null }, { label: ok, value: true, cls: danger ? "danger" : "primary" }]));
}

export const DISCARD = "編集中の変更を破棄";

export const listing = signal<api.Listing | null>(null);
export const listError = signal("");
export const listBusy = signal(false);
export type ListTab = "mine" | "shared" | "all" | "fav" | "recent" | "asked";
export const listTab = signal<ListTab>("mine");

/** 開いているダッシュボード（新しく作っているときは id が ""）。 */
export const item = signal<DashItem | null>(null);
/** 保存してあるダッシュボード（item の題・説明・見せる相手は編集中に変わる。やめたときに戻し、保存のときに違いを文にする）。 */
export let stored: DashItem | null = null;
/** その版を替える（開いた・保存した・取り込んだとき）。 */
export const setStored = (it: DashItem | null): void => { stored = it; };
/** 変更履歴から見ている前の版（見るだけ。null は今の版）。 */
export const viewing = signal<(Past & { description: string }) | null>(null);
/** 出している構成（編集中は手元の案）。 */
export const layout = signal<Layout>(newLayout());
export const editing = signal(false);
export const dirty = signal(false);
/** 練習用のダッシュボード（チュートリアル。dash/tutorial/）を出している: 「保存」は画面の中だけで、MIKAGE には何も頼まない。
 * ほかのダッシュボードを開く・作る・閉じると終わり（null）。saved: 「保存」を押した。 */
export const practice = signal<{ saved: boolean } | null>(null);
/** 共通の条件の今の値。 */
export const values = signal<Record<string, string>>({});
export const results = signal<Record<string, PanelResult>>({});
export const openError = signal("");
export const opening = signal(false);
/** 読めなかったところ（構成の一部）。 */
export const problems = signal<string[]>([]);
/** 編集の窓で開いているパネル（新しいパネルは新しい id）。 */
export const editorPanel = signal<Panel | null>(null);
/** ダッシュボードの設定の窓。 */
export const settingsOpen = signal(false);
/** 「共有…」の窓。 */
export const shareOpen = signal(false);
/** 編集中の右の欄「大きさと見た目」（開いているか・このパネルか全体か・対象のパネル）。 */
export const lookOpen = signal(false);
export const lookTab = signal<"panel" | "board">("panel");
export const lookPanel = signal("");
/** 「ダッシュボードに追加」の窓（足すパネル）。 */
export const adding = signal<{ panel: Panel; fromResult: boolean } | null>(null);
/** SQL の画面でパネルを書き直している（「パネルに反映」で戻る）。 */
export const sqlEdit = signal<{ panelId: string; title: string } | null>(null);
export const lastRun = signal<number | null>(null);
/** 全部を読み直した回数（「更新」・自動更新・開いたとき・つなぎ直したとき。コメントもいっしょに読み直す）。 */
export const asked = signal(0);
/** データの読み込みの様子（名前ごと）。 */
export const dataResults = signal<Record<string, DataResult>>({});
/** 選択（パネルごとに 1 つ）。 */
export const selections = signal<Selection[]>([]);
/** 見えている範囲（AOI）でほかのパネルを絞る地図（1 枚だけ。box は [西, 南, 東, 北]、地図が知らせるまで null）。 */
export const aoiSet = signal<{ panel: string; box: Box | null } | null>(null);
/** 今の範囲の絞り込み（地図のパネルを消した・地図でなくしたら null）。 */
export const aoi = computed(() => {
  const a = aoiSet.value;
  return a && layout.value.panels.some((p) => p.id === a.panel && p.kind === "map") ? a : null;
});
/** データの窓を開いている。 */
export const dataOpen = signal(false);
/** 大きく出しているパネル（null はなし）。 */
export const maximized = signal<string | null>(null);
/** 重ねたパネルの、今出しているタブ（重ねる先の id → 出すパネルの id）。 */
export const activeTab = signal<Record<string, string>>({});
/** 開いたときの案内を出しているか。 */
export const splashOpen = signal(false);
/** パネルの答えを表で見る窓（パネルの id。null は閉じる）。 */
export const dataView = signal<string | null>(null);
/** 期間の切り替えの今の値（"all"・決まった範囲の名前・「YYYY-MM-DD~YYYY-MM-DD」。"" は期間の切り替えを出さない）。 */
export const period = signal("");
/** 元の記録を見る窓（null は閉じる）。 */
export const records = signal<{ title: string; note: string; answer: sql.Answer; data: string } | null>(null);
/** この画面を閉じるまでの条件の組（見る人が付けたもの。保存しない）。 */
export const sessionMarks = signal<Bookmark[]>([]);
/** 元に戻す・やり直すの数（ボタンの使える・使えない）。 */
export const undoState = signal({ undo: 0, redo: 0 });

// ---- 書き込みを待つ ------------------------------------------------------------------------------------

/** MIKAGE に頼んで答えを待っている書き込み（"" はなし）。 */
export type Writing = "" | "save" | "copy" | "delete" | "add" | "share" | "review";
export const writing = signal<Writing>("");
/** 保存・削除の答えを待つ間（編集を止める。待つ間の変更が保存した構成で消えないように）。 */
export const locked = computed(() => writing.value === "save" || writing.value === "delete");

/** 書き込みは 1 つずつ（待つ間にもう一度押しても頼まない。新しいダッシュボードが重複しないように）。 */
export async function alone<T>(what: Exclude<Writing, "">, work: () => Promise<T>): Promise<T | undefined> {
  if (writing.peek()) return undefined;
  writing.value = what;
  try {
    return await work();
  } finally {
    writing.value = "";
  }
}

/** 書き込みの結果（note は、いっしょに書けなかったもの: 変更履歴など）。 */
export const said = (text: string, note: string): void => { if (note) status(`${text}（${note}）`, "warn"); else status(text); };

/** 次に新しく保存する（複製する）ダッシュボードの ID。保存できるまで変えない（api.ts の newId）。 */
export let nextId = api.newDashId();
/** 次の ID に替える（保存できた・ほかのものを開いた）。 */
export const renewId = (): void => { nextId = api.newDashId(); };
/** テンプレートの窓・データから提案の窓・条件の組の窓。 */
export const templatesOpen = signal(false);
export const suggestOpen = signal(false);
export const bookmarksOpen = signal(false);
/** ドリルダウンでたどった段（パネルの id → 段。開き直すと全体に戻る）。 */
export const drills = signal<Record<string, DrillStep[]>>({});
/** ドリルスルーで開く前のダッシュボード（「戻る」で開き直す）。 */
export const backStack = signal<{ id: string; title: string; given: Record<string, string> }[]>([]);

export const readOnly = computed(() => listing.value?.readOnly ?? true);
/** 入力の部品は表示だけにするか（大画面用・公開前の確認用）。 */
export const showOnly = computed(() => layout.value.use === "wall" || Boolean(item.value?.draftOf));
export const canEdit = computed(() => (Boolean(practice.value) || !readOnly.value) && !viewing.value && Boolean(item.value) && (item.value!.id === "" || canSave(item.value!)));
export const params = computed(() => paramsOf(layout.value.panels, layout.value.params));
/** IN_AOI の並びに使う :名前（値の横に「AOI を選択」）。 */
export const aoiNames = computed(() => [...new Set([...layout.value.data, ...withLayers(layout.value.panels)].flatMap((x) => (usesAoi(x.text) ? aoiParams(x.text).list : [])))]);

// ---- アドレス・はじめの値 ------------------------------------------------------------------------------

/** アドレス・リンクの ID（まだ保存していない確認用は、公開中のもの）。 */
export const linkIdOf = (it: DashItem): string => (it.revision ? it.id : homeId(it));

/** アドレスを今のダッシュボードと値に合わせる（開き直すと同じものが出る）。 */
export function syncHash(): void {
  const it = item.peek();
  const want = it?.id ? hashOf(linkIdOf(it), values.peek()) : "";
  const now = location.hash;
  if (currentView.peek() !== "dashboard") return;
  if (want && now !== want) history.replaceState(null, "", want);
  if (!want && now.startsWith("#dashboard")) history.replaceState(null, "", "#dashboard");
}

/** アドレスの ID と値のとおりに、もう出しているか。 */
export function isShown(id: string, given: Record<string, string>): boolean {
  const it = item.peek();
  const now = it?.id ? parseHash(hashOf(linkIdOf(it), values.peek())) : null;
  const names = Object.keys({ ...now?.values, ...given });
  return now?.id === id && names.every((k) => now.values[k] === given[k]);
}

/** アドレスで期間・条件の組を渡す名前（?期間=7d・?条件の組=名前）。 */
export const PERIOD_KEY = "期間";
export const MARK_KEY = "条件の組";

/** 開いたときの期間（アドレスの ?期間= か、決めたはじめの期間。期間の切り替えを出さないときは ""）。 */
export function initialPeriod(l: Layout, given: Record<string, string>): string {
  if (!l.period) return "";
  const v = given[PERIOD_KEY];
  return v && isPeriod(v) ? v : isPeriod(l.period) ? l.period : "all";
}

export function initialValues(l: Layout, given: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of paramsOf(l.panels, l.params)) out[p.name] = given[p.name] ?? p.value;
  return out;
}

// ---- パネル --------------------------------------------------------------------------------------------

/**
 * SELECT * でも形状（SHAPE）を読むか: データ（記録 1 件が 1 行。地図のパネルの元になる）と、地図・3D マップのパネル。
 * ほかのパネル・SHAPE と書いた SQL は書いたとおり。
 */
export const wantsShapeFor = (kind: PanelKind | "data", text: string) => (kind === "data" || MAPS.has(kind)) && selectsAll(text);

/** id のパネル（地図に重ねたレイヤーのパネル「<パネル>~<レイヤー>」も）。 */
export const panelById = (id: string, panels: Panel[] = layout.peek().panels): Panel | undefined => withLayers(panels).find((x) => x.id === id);

export function setResult(id: string, r: PanelResult | null): void {
  const next = { ...results.peek() };
  if (r) next[id] = r;
  else delete next[id];
  results.value = next;
}

/** 問い（中の指標の式も）が関数を使うパネル（地図に重ねたレイヤーも）。 */
export function using(l: Layout, test: (text: string) => boolean): Panel[] {
  const inMetrics = (l.metrics ?? []).some((m) => test(m.expr));
  return withLayers(l.panels).filter((p) => p.lang === "sql" && (test(p.text) || (inMetrics && p.text.includes("指標"))));
}

// ---- 版と、保存できなかったわけ ------------------------------------------------------------------------

/** 保存した版（読んだものを、比べる形に）。 */
export const versionOf = (it: DashItem): Version => ({ title: it.title, description: it.description, shared: it.shared, layout: it.layout ?? newLayout() });
/** 編集を始めた版（ほかの人の版と合わせるときの元）。 */
export const storedNow = () => stored;

/** 結果の文での呼び方（確認用は、公開中と区別して）。 */
export const called = (it: DashItem): string => `${it.draftOf ? "確認用" : ""}「${it.title}」`;

/** 保存できなかったわけのうち、続きのあるもの: ほかの人が先に保存（E301）・削除（E302）。 */
export type Refused = "newer" | "gone" | "shut";
const REFUSED: Record<string, Refused | undefined> = { E301: "newer", E302: "gone" };
export const refusedBy = (e: unknown): Refused | undefined => (e instanceof api.DashError ? REFUSED[e.id] : undefined);
