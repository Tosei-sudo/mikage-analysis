// 入力の窓口（MIKAGE の mikage/input/<部品>/…。QGIS_SKYWATCH の mikage/core/dash_inputs）への頼みと、書いたあとの読み直し。
// 書くのは MIKAGE（このページは ArcGIS へ書かない）。MIKAGE は書いた表の URL を wrote で返し、ここでその表を読むデータ・パネルを読み直す。
import { effect, signal } from "@preact/signals-react";
import { limit, sentCap } from "../core/limit";
import { READING_MS, stillReading, windowJson } from "../core/mikage";
import * as sql from "../ui/sql/state";
import { tablesWritten, toReload } from "./inputs";
import * as st from "./state";

/** 頼みが通らなかったとき（MIKAGE の理由をそのまま）。 */
export class InputError extends Error {}

const BASE = "mikage/input/";

/** 部品の今の様子（GET mikage/input/state の parts の 1 つ。ほかの値は部品ごと）。 */
export interface PartState {
  label: string;
  ok: boolean;
  why: string;
  /** 表示の上限を超えるものを 1 件ごとに除けるか（除けない部品は、上限のある頼みを断る）。 */
  capped?: boolean;
  [key: string]: unknown;
}

export interface InputState {
  /** 何も書けない理由（"" は書ける）。 */
  problem: string;
  /** 書き込む人（MIKAGE の利用者のユーザー名）。 */
  user: string;
  parts: Record<string, PartState>;
}

const send = <T>(path: string, cap: string, body?: unknown): Promise<T> => windowJson<T>(`${BASE}${path}${cap ? `?cap=${encodeURIComponent(cap)}` : ""}`, body, (m) => new InputError(m));

/** 部品への頼み（POST mikage/input/<part>/<path>。cap: 表示の上限の鍵）。答えに wrote があれば、その表を読むデータ・パネルを読み直す。 */
export async function inputCall<T>(part: string, path: string, body: unknown = {}, cap = ""): Promise<T> {
  return noteWritten(await send<T>(`${encodeURIComponent(part)}/${path.replace(/^\/+/, "")}`, cap, body));
}
/** ダッシュボードの部品ではない画面（チケット。tickets/api.ts）からの頼み。path は「部品/頼み?問い」、body なしは GET。 */
export const inputAsk = async <T>(path: string, body?: unknown): Promise<T> => noteWritten(await send<T>(path, "", body));

function noteWritten<T>(v: T): T {
  const wrote = (v as { wrote?: unknown } | null)?.wrote;
  if (Array.isArray(wrote) && wrote.length) afterWrite(wrote.filter((u): u is string => typeof u === "string"));
  return v;
}

/** 入力の窓口の様子（開いたときと、日付が変わったとき。部品のパネルが読む）。 */
export const inputState = signal<InputState | null>(null);
export const inputStateError = signal("");
let asking: Promise<void> | null = null;
let round = 0;
/** 読んだ日（日本時間。様子の「今日」「明日」・期間の既定は MIKAGE が日本時間の日付で返す）。 */
let loadedDay = 0;
const dayNow = (): number => Math.floor((Date.now() + 9 * 3600_000) / 86400_000);

export function loadInputState(force = false): Promise<void> {
  if (asking && !force) return asking;
  if (inputState.peek() && !force) return Promise.resolve();
  if (!inputState.peek()) inputStateError.value = "";
  const mine = ++round;
  asking = (async () => {
    try {
      const day = dayNow();
      const got = await send<InputState>("state", sentCap(limit.peek()));
      if (mine !== round) return;
      inputState.value = got;
      inputStateError.value = "";
      loadedDay = day;
      if (stillReading(got.problem)) setTimeout(() => { if (mine === round) void loadInputState(true); }, READING_MS);
    } catch (e) {
      if (mine === round) inputStateError.value = (e as Error).message;
    } finally {
      if (mine === round) asking = null;
    }
  })();
  return asking;
}

// 表示の上限が変わったら、前の上限で聞いた様子は使わない（出ている部品のパネルが聞き直す）
let askedCap = "";
effect(() => {
  const cap = sentCap(limit.value);
  if (cap === askedCap) return;
  askedCap = cap;
  round++;
  asking = null;
  inputState.value = null;
  inputStateError.value = "";
});

/** 出したままのときの見直し: まだ読めていない・日付が変わったなら読み直す（部品のパネルが 1 分ごとに呼ぶ）。 */
export async function keepInputState(): Promise<void> {
  if (!inputState.peek() || loadedDay !== dayNow()) await loadInputState(true);
}

/** 最後に書いた表（部品のパネルが同じ表を見ていれば読み直す）。 */
export const written = signal<{ at: number; urls: string[] }>({ at: 0, urls: [] });

/** MIKAGE が書いた表（URL）を読むデータ・自分の問いのパネルを読み直す（覚えた答えは忘れ、前の答えを出したまま）。 */
export function afterWrite(urls: string[]): void {
  if (!urls.length) return;
  sql.forgetTables(urls);
  const names = tablesWritten(urls, sql.tables.peek());
  const again = toReload(names, st.layout.peek().data, st.layout.peek().panels);
  if (again.data.length) st.loadData(again.data, false, true);
  if (again.panels.length) st.schedule(again.panels);
  written.value = { at: Date.now(), urls };
}
