// 入力の窓口（MIKAGE の mikage/input/<部品>/…。QGIS_SKYWATCH の mikage/core/dash_inputs）への頼みと、書いたあとの読み直し。
// 書くのは MIKAGE（このページは ArcGIS へ書かない）。MIKAGE は書いた表の URL を wrote で返し、ここでその表を読むデータ・パネルを読み直す。
import { signal } from "@preact/signals-react";
import { MIKAGE_GONE } from "../core/mikage";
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
  [key: string]: unknown;
}

export interface InputState {
  /** 何も書けない理由（"" は書ける）。 */
  problem: string;
  /** 書き込む人（MIKAGE の利用者のユーザー名）。 */
  user: string;
  parts: Record<string, PartState>;
}

async function send<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, cache: "no-store" });
  } catch {
    throw new InputError(MIKAGE_GONE);
  }
  const text = await res.text();
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch { /* JSON でない答え */ }
  const message = (value as { error?: { message?: string } } | null)?.error?.message;
  // 合言葉が違う（MIKAGE が新しく立てたサーバー）・入力の窓口のない MIKAGE
  if (res.status === 404) throw new InputError(message && message !== "ない" ? message : MIKAGE_GONE);
  if (!res.ok) throw new InputError(message || `MIKAGE から応答なし（${res.status}）`);
  return value as T;
}

/** 部品への頼み（POST mikage/input/<part>/<path>）。答えに wrote があれば、その表を読むデータ・パネルを読み直す。 */
export async function inputCall<T>(part: string, path: string, body: unknown = {}): Promise<T> {
  const v = await send<T>(`${encodeURIComponent(part)}/${path.replace(/^\/+/, "")}`, body);
  const wrote = (v as { wrote?: unknown } | null)?.wrote;
  if (Array.isArray(wrote) && wrote.length) afterWrite(wrote.filter((u): u is string => typeof u === "string"));
  return v;
}

/** 入力の窓口の様子（開いたときに 1 回。部品のパネルが読む）。 */
export const inputState = signal<InputState | null>(null);
export const inputStateError = signal("");
let asking: Promise<void> | null = null;

export function loadInputState(force = false): Promise<void> {
  if (asking && !force) return asking;
  if (inputState.peek() && !force) return Promise.resolve();
  asking = (async () => {
    try {
      inputState.value = await send<InputState>("state");
      inputStateError.value = "";
    } catch (e) {
      inputStateError.value = (e as Error).message;
    } finally {
      asking = null;
    }
  })();
  return asking;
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
