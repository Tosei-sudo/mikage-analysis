// AOI の名前（IN_AOI・「AOI を選択」）のもとを読む: 共有の関心地域・リスト（基礎情報 masters.ts と同じ読み方）と、個人の関心地域・地点
// （読むのは表示の上限（core/limit.ts）によらず、使うときに除く: SQL の画面でも使うため。MIKAGE から開いていれば MIKAGE の入力の窓口の一覧、なければ表の自分の行。どちらも読むだけ）。main.ts が 1 度読む。
import { computed, signal } from "@preact/signals-react";
import { type Limit, limit, nameOver } from "../core/limit";
import { mikage } from "../core/mikage";
import { type AoiFinder, setAoiFinder, setAoiLoader } from "../sql/aoi";
import { esriWkt } from "../sql/esri-read";
import { quoteName, sqlQuote } from "../sql/text";
import * as sql from "../ui/sql/state";
import { currentView } from "../ui/views";
import { type OwnPlace, aoiFinder, tableOfOwn } from "./aoi-book";
import { inputCall, written } from "./input-api";
import * as masters from "./masters";
import { type AreaBook, me } from "./places";

/** 個人の関心地域・地点（自分のもの）と、読めなかった理由。 */
export const own = signal<{ places: OwnPlace[]; why: string }>({ places: [], why: "" });
export const aoiState = signal<"idle" | "running" | "done">("idle");
/** 今の名前の引き方（画面の、見つからない AOI の印。読むまで null）。 */
export const finder = signal<AoiFinder | null>(null);

/** 読んだものを使う間（ms。問い合わせを覚えておく時間と同じ 5 分）。 */
const KEEP_MS = 5 * 60_000;
let at = -Infinity;
let loading: Promise<void> | null = null;

/** MIKAGE の「個人の関心地域・地点」の一覧（dash/inputs/Interests.tsx と同じ窓口）。 */
async function ownOfMikage(): Promise<OwnPlace[]> {
  const v = await inputCall<{ items?: { id: string; kind: string; name: string; point?: [number, number]; rings?: number[][][] }[] }>("interests", "list");
  return (v?.items ?? []).map((x) => ({
    id: x.id, name: x.name, kind: x.kind === "point" ? "point" as const : "area" as const, wkt: esriWkt(x.point ? { x: x.point[0], y: x.point[1] } : { rings: x.rings ?? [] }) ?? "",
  }));
}

/** 表の自分の行（所有者は大文字・小文字を問わずに比べる: MIKAGE と同じ）。表がなければ null。 */
async function ownOfTable(kind: "TBL_INTEREST_AREA" | "TBL_INTEREST_POINT", users: string[]): Promise<OwnPlace[] | null> {
  const t = masters.tableOf(kind);
  if (!t) return null;
  const owner = quoteName(t.col("owner"));
  const mine = users.map((u) => `${owner} LIKE ${sqlQuote(u.replace(/[\\%_]/g, "\\$&"))} ESCAPE '\\'`).join(" OR ");
  const a = await sql.query("sql", `SELECT ${quoteName(t.col("id"))}, ${quoteName(t.col("name"))}, SHAPE FROM ${quoteName(t.name)} WHERE ${mine}`, {}, { force: true, over: null });
  return a.rows.map((r) => ({ id: String(r[0] ?? ""), name: String(r[1] ?? "").trim(), kind: kind === "TBL_INTEREST_POINT" ? "point" as const : "area" as const, wkt: String(r[2] ?? "") }));
}

async function readOwn(): Promise<{ places: OwnPlace[]; why: string }> {
  const done = (places: OwnPlace[]) => ({ places: places.filter((p) => p.name).sort((a, b) => a.name.localeCompare(b.name, "ja")), why: "" });
  let why = "";
  if (mikage.inputs) {
    try {
      return done(await ownOfMikage());
    } catch (e) {
      why = (e as Error).message; // 下の、表からの読み方で
    }
  }
  const users = [...new Set([...masters.signedInUsers(), me()].filter(Boolean))];
  if (!masters.tableOf("TBL_INTEREST_AREA") && !masters.tableOf("TBL_INTEREST_POINT")) return { places: [], why: "設定ファイルに個人の関心地域・地点の表なし" };
  if (!users.length) return { places: [], why: why || "サインイン中のユーザー名が不明なため、個人の関心地域は読み込み不可" };
  try {
    const all = await Promise.all([ownOfTable("TBL_INTEREST_AREA", users), ownOfTable("TBL_INTEREST_POINT", users)]);
    return done(all.flatMap((x) => x ?? []));
  } catch (e) {
    return { places: [], why: `個人の関心地域の読み込みに失敗: ${(e as Error).message}` };
  }
}

/** 「AOI を選択」に出すもの（ダッシュボードの画面では、表示の上限を超える表のものを除く）。 */
export const choices = computed<{ book: AreaBook | null; places: OwnPlace[]; over: Limit | null }>(() => {
  const over = currentView.value === "dashboard" ? limit.value : null;
  return { book: over ? masters.areas.value : masters.allAreas.value, places: over ? own.value.places.filter((p) => !nameOver(over, tableOfOwn(p))) : own.value.places, over };
});

/** 名前の引き方を、今読んであるものに。 */
function refresh(): void {
  const i = masters.info.peek().area;
  finder.value = aoiFinder(masters.allAreas.peek(), own.peek().places, {
    ...(masters.allAreas.peek() ? {} : { shared: i.state === "error" ? `関心地域の読み込みに失敗: ${i.error}` : i.note ?? "" }), own: own.peek().why,
  });
  setAoiFinder(finder.peek());
}

/** 関心地域を読む（読んで 5 分のうちは読まない。force でいつも）。失敗しても終わる（理由は名前を引いたときに出す）。 */
export function loadAois(force = false): Promise<void> {
  if (!force && Date.now() - at < KEEP_MS) return Promise.resolve();
  loading ??= (async () => {
    aoiState.value = "running";
    try {
      const [, mine] = await Promise.all([masters.load(["area"]), readOwn()]);
      own.value = mine;
      at = Date.now();
    } finally {
      refresh();
      aoiState.value = "done";
      loading = null;
    }
  })();
  return loading;
}

/** 次に使うときに読み直す。 */
const forget = () => { at = -Infinity; };

setAoiLoader(() => loadAois());
window.addEventListener("mikage:config", () => {
  forget();
  finder.value = null;
  setAoiFinder(null);
  aoiState.value = "idle";
});
// 入力の部品で関心地域を直した・ダッシュボードの条件「地域」が読み直した
let seen = written.peek().at;
written.subscribe((w) => {
  if (w.at !== seen) forget();
  seen = w.at;
});
masters.allAreas.subscribe((book) => {
  if (book && at > 0) refresh();
});
