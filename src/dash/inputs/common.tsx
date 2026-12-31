// 入力の部品の本体（inputs/<名前>.tsx）が使う共通のもの: 本体に渡すもの・画像の渡し方・押して待つ・日時の言葉。
import { useEffect, useRef, useState } from "react";
import { timeText } from "../../core/zone";
import type { Panel } from "../model";
import type { PartState } from "../input-api";
import { type ImageItem, type InputPart, type TargetRow, imageItem } from "../inputs";
import { cardColumns } from "../image-cards";
import { catalogOfData } from "../mikage-views";

/** 部品の本体に渡すもの。 */
export interface InputProps {
  p: Panel;
  part: InputPart;
  /** 部品の今の様子（MIKAGE の state。ok・why のほかは部品ごと）。 */
  state: PartState;
  /** 書き込む人（MIKAGE の利用者のユーザー名）。 */
  user: string;
  /** 大画面（表示だけ。書き込みのボタンは出さないか押せない）。 */
  wall: boolean;
  /** 対象（ほかのパネルで選んだ行。対象のない部品は []）。 */
  targets: TargetRow[];
  /** 一覧を自分で出す部品（target.scope）: ほかのパネルの選択で絞ったこのパネルのデータの ID（選んでいなければ null）。 */
  scope?: Set<string> | null;
  /** 一覧を自分で出す部品: このパネルのデータの ID の列（部品から選ぶとき。なければ ""）。 */
  column?: string;
  /** 部品への頼み（POST mikage/input/<部品>/<path>。答えに wrote があれば読み直す）。 */
  call: <T>(path: string, body?: unknown) => Promise<T>;
}

/** 大画面のときの言葉。 */
/** 公開前の確認用で見ているとき。 */
export const DRAFT_NOTE = "公開前の確認用のため表示のみ（入力は公開中の版で可能）";
export const WALL_NOTE = "大画面の設定のため表示のみ（「設定…」の使い方を「手元」にすると入力可）";

/** 対象の行 → MIKAGE に渡す画像（データの表の画像カタログの列で）。 */
export function imageItems(p: Panel, rows: TargetRow[]): ImageItem[] {
  const cat = catalogOfData(p.data);
  const cols = cat ? cardColumns(cat.table) : { acquired: "", sensor: "" };
  return rows.map((t) => imageItem(t, cols, cat?.label ?? ""));
}

export interface Act {
  busy: boolean;
  error: string;
  setError: (s: string) => void;
  /** 押して待つ。 */
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  /** 入力欄の保存を押して待つ。失敗の理由（「名前を入力」など）は、欄を直したら消す（useMended）。 */
  save: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  /** 欄を直した: 保存で出た失敗の理由を消す（一覧を読めなかった理由などは残す）。 */
  mended: () => void;
  /** 読む（対象を選び直した・読み直した）。あとから読み始めたものがあれば、遅れて届いた前の答え・失敗は捨てる。 */
  read: <T>(ask: () => Promise<T>, take: (v: T) => void) => Promise<void>;
}

/** 押して待つ・読んで待つ（busy の間は押せない。失敗の理由は error に）。 */
export function useAct(): Act {
  const [waiting, setWaiting] = useState(0);
  // saving: 入力欄の保存で出た理由（欄を直したら消す）
  const [failed, setFailed] = useState({ error: "", saving: false });
  const setError = (error: string) => setFailed({ error, saving: false });
  const reading = useRef(0);
  const run = async <T,>(work: () => Promise<T>, saving = false): Promise<T | undefined> => {
    setWaiting((n) => n + 1);
    setError("");
    try {
      return await work();
    } catch (e) {
      setFailed({ error: (e as Error).message, saving });
      return undefined;
    } finally {
      setWaiting((n) => n - 1);
    }
  };
  const read = async <T,>(ask: () => Promise<T>, take: (v: T) => void): Promise<void> => {
    const n = ++reading.current;
    await run(async () => {
      try {
        const v = await ask();
        if (n === reading.current) take(v);
      } catch (e) {
        if (n === reading.current) throw e;
      }
    });
  };
  return {
    busy: waiting > 0, error: failed.error, setError, run, read, save: (work) => run(work, true),
    mended: () => setFailed((x) => (x.saving ? { error: "", saving: false } : x)),
  };
}

/** 入力欄の値（values: 欄・描いた形）を直したら、保存で出た赤い字を消す。 */
export function useMended(act: Act, ...values: unknown[]): void {
  useEffect(() => act.mended(), [JSON.stringify(values)]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** 日時（ms）の画面の言葉（なしは ""）。 */
export const when = (ms: unknown): string => (typeof ms === "number" && Number.isFinite(ms) ? timeText(ms) : "");

