// 入力「観測記録の作成」に混ぜる AI の結果の決まり（2026-12-25 tsudo「AI検出の連携はどうなつて？？」、カード「QGIS と同じ所までつなぐ」）:
// 窓口 obs_new/ai の答えの形・出どころの言葉・要確認の順・画像の印・フォームの値。DOM なし（単体テストが読む）。
// 記録との照合（一致・候補・新規・点検で継続）を決めるのも書くのも MIKAGE（mikage/core/dash_inputs/obs_ai.py。QGIS の観測記録と同じ決まり）。
import { kmText } from "../../obs/distance";
import { pathOf, titleOf } from "../../obs/title";
import type { Board, Mark, Place } from "../recording";
import { type Around, type Candidate, type Carried, type Form, type Rec, blank, formOf, numText, openedWith } from "./obs-new";

/** 結果がこれかもしれない対象物。 */
export interface AiOption {
  object: string;
  name: string;
  kind: string;
  /** 前の位置からの距離（m）。 */
  distance: number;
  text: string;
  reasons: string[];
  rule: string;
}

/** AI の結果 1 つ（記録していないもの）。 */
export interface AiResult {
  /** 結果の札（出どころと ID）。 */
  tag: string;
  source: string;
  cls: string;
  /** AI の言うクラス名（設定ファイルで読み替えたあと）。 */
  called: string;
  kind: string;
  /** 分類が決まらないわけ（"" は決まっている）。 */
  problem: string;
  name: string;
  activity: string;
  confidence: string;
  note: string;
  score: number | null;
  model: string;
  detectedAt: number | null;
  lon: number;
  lat: number;
  length: number | null;
  width: number | null;
  heading: number | null;
  ring: Place[] | null;
  origin: string;
  /** 一致した対象物がある・どれとも一致しない・この画像の記録がもうある。 */
  state: "matched" | "new" | "here";
  object?: string;
  distance?: number;
  reasons?: string[];
  rule?: string;
  /** 緑にする（確認不要の確信度以上。点検で継続の設定があれば、継続になるもの）。 */
  sure?: boolean;
  /** 点検して完了で継続になる。 */
  settled?: boolean;
  /** 人が選んだ。 */
  picked?: boolean;
  options?: AiOption[];
  record?: string;
  /** 結合画像: 場所のあるシーンの画像 ID。 */
  scene?: string;
}

export interface AiRead {
  on: true;
  /** 記録できないわけ（"" はできる）。 */
  why: string;
  problems: string[];
  /** 点検で継続の設定（checkScore）あり。 */
  checks: boolean;
  total: number;
  below: number;
  recorded: number;
  rejected: number;
  unplaced: number;
  results: AiResult[];
  /** 候補: 対象物 → 結果の札。 */
  maybe: Record<string, string>;
  /** 近くに結果のない対象物。 */
  none: string[];
  more: number;
  over: number;
}

/** 人の言ったこと（頼みに毎回添える）。 */
export interface AiSay {
  least: number;
  sure: number;
  /** 結果の札 → 対象物（"" はどれでもない）。 */
  picks: Record<string, string>;
  /** AI のクラス名 → 分類（"" は除く）。 */
  kinds: Record<string, string>;
}

export const LEASTS = [0, 0.3, 0.5, 0.7, 0.8, 0.9];
export const SURES = [0.6, 0.7, 0.8, 0.9, 0.95];
/** 新規をまとめて記録する前に確かめる数（これより多いとき）。 */
export const ASK_OVER = 20;
/** 一度に記録・誤検出にできる数（MIKAGE の MOST_AT_ONCE）。 */
export const MOST_AT_ONCE = 300;

/** 覚えた確信度（表示の好み）。 */
export function readScores(raw: string | null): Pick<AiSay, "least" | "sure"> {
  const [least, sure] = (raw ?? "").split(",").map(Number);
  return { least: LEASTS.includes(least) ? least : 0, sure: SURES.includes(sure) ? sure : 0.8 };
}
export const scoresText = (x: Pick<AiSay, "least" | "sure">): string => `${x.least},${x.sure}`;

/** 引きやすくしたもの（can: 記録できる）。 */
export interface Ai {
  read: AiRead;
  can: boolean;
  byTag: Map<string, AiResult>;
  /** 対象物 → 一致した結果。 */
  matched: Map<string, AiResult>;
  maybe: Map<string, AiResult>;
  none: Set<string>;
  fresh: AiResult[];
  /** この画像の記録 → 同じ場所の結果。 */
  here: Map<string, AiResult>;
}

export function aiOf(read: AiRead): Ai {
  const byTag = new Map(read.results.map((r) => [r.tag, r]));
  const of = (state: AiResult["state"]) => read.results.filter((r) => r.state === state);
  return {
    read, can: !read.why, byTag, fresh: of("new"), none: new Set(read.none),
    matched: new Map(of("matched").map((r) => [r.object!, r])),
    maybe: new Map(Object.entries(read.maybe).flatMap(([thing, tag]) => { const r = byTag.get(tag); return r ? [[thing, r] as const] : []; })),
    here: new Map(of("here").map((r) => [r.record!, r])),
  };
}

export const scoreText = (score: number | null): string => (score === null ? "" : score.toFixed(2));
const metres = (m: number | undefined): string => (m === undefined ? "" : kmText(m));
const optionOf = (r: AiResult, thing: string): AiOption | undefined => r.options?.find((o) => o.object === thing);

/** 前後の画像の対象物の「出どころ」（AI の結果がない画像・対象の外の大分類なら null）。 */
export interface Origin {
  look: "sure" | "match" | "maybe" | "none";
  text: string;
  tip: string;
  result: AiResult | null;
}
export function originOf(ai: Ai | null, thing: string): Origin | null {
  if (!ai) return null;
  const hit = ai.matched.get(thing);
  if (hit) {
    const text = ["AI 一致", [scoreText(hit.score), metres(hit.distance)].filter(Boolean).join("・")].filter(Boolean).join(" ");
    const how = !ai.can ? "この対象物と一致"
      : hit.settled ? "この対象物と一致。「継続」で AI の位置・大きさで記録。そのままでも「点検して完了」の一覧に出て、継続になる（活動・備考は付かない）"
        : "この対象物と一致。「継続」で AI の位置・大きさで記録";
    return { look: hit.sure ? "sure" : "match", text, result: hit, tip: [hit.origin, hit.reasons?.join("・"), hit.rule ? `継続の判定のルール「${hit.rule}」に当てはまる` : "", how].filter(Boolean).join("\n") };
  }
  const near = ai.maybe.get(thing);
  if (near) {
    const o = optionOf(near, thing);
    return {
      look: "maybe", text: ["AI 候補", [scoreText(near.score), metres(o?.distance)].filter(Boolean).join("・")].filter(Boolean).join(" "), result: near,
      tip: [near.origin, o?.reasons.join("・"), "この対象物かもしれない結果（「AI 新規」にも表示）"].filter(Boolean).join("\n"),
    };
  }
  return ai.none.has(thing) ? { look: "none", text: "AI 該当なし", tip: "この対象物の近くに AI の結果なし（消失か、AI の見落とし）", result: null } : null;
}

/** 上の行の言葉（結果の数）。 */
export function summaryOf(ai: Ai): string {
  const { read } = ai;
  if (!read.total) return read.problems.length ? "AI の結果の取得に失敗" : "AI の結果なし";
  const settled = [...ai.matched.values()].filter((r) => r.settled).length;
  if (!ai.matched.size && !ai.fresh.length) return read.below ? `AI の結果なし（下限より低い ${read.below} 件を除く）` : "AI の結果はすべて記録済み";
  const fresh = ai.fresh.length + read.more;
  return `AI ${[
    ai.matched.size ? `一致 ${ai.matched.size}${settled ? `（点検で継続 ${settled}）` : ""}` : "", fresh || !ai.matched.size ? `新規 ${fresh}` : "", ai.none.size ? `該当なし ${ai.none.size}` : "",
  ].filter(Boolean).join("・")}`;
}

/** 要確認（確信度が「確認不要」より低い、一致と新規）を、確信度の低い順に。 */
export function queueOf(ai: Ai, sure: number): AiResult[] {
  return [...ai.matched.values(), ...ai.fresh].filter((r) => r.score === null || r.score < sure)
    .sort((a, b) => Number(a.score === null) - Number(b.score === null) || (a.score ?? 0) - (b.score ?? 0));
}
/** 次の要確認（tag の次。なければ先頭）。 */
export function nextOf(queue: AiResult[], tag: string): AiResult | null {
  if (!queue.length) return null;
  return queue[(queue.findIndex((r) => r.tag === tag) + 1) % queue.length];
}

/** 一致した対象物の継続に添える、対象物 → 結果の札（記録できないときはなし）。 */
export function foundFor(ai: Ai | null, things: string[]): Record<string, string> {
  if (!ai?.can) return {};
  return Object.fromEntries(things.flatMap((t) => { const r = ai.matched.get(t); return r ? [[t, r.tag]] : []; }));
}

/** 書いた分を、読み直しを待たずに外す（gone: 記録・誤検出にした結果、records: 書いた記録）。 */
export function withoutDone(read: AiRead, gone: Set<string>, records: Rec[] = []): AiRead {
  const things = new Set(records.map((r) => r.objectId));
  const out = (r: AiResult) => gone.has(r.tag) || (r.state === "matched" && things.has(r.object!));
  return {
    ...read, results: read.results.filter((r) => !out(r)), none: read.none.filter((t) => !things.has(t)),
    maybe: Object.fromEntries(Object.entries(read.maybe).filter(([thing, tag]) => !things.has(thing) && !gone.has(tag))),
  };
}

// ---- フォーム ----------------------------------------------------------------------------------------

const isKind = (kinds: string[], kind: string): boolean => Boolean(kind) && kinds.some((k) => k === kind || k.startsWith(`${kind} > `));

/** 新規の結果のフォーム（分類体系にないクラスは、分類を空に）。 */
export function formOfNew(r: AiResult, kinds: string[]): Form {
  return openedWith({
    ...blank({ kind: isKind(kinds, r.kind) ? r.kind : "", activity: r.activity, confidence: r.confidence }),
    object: r.name, note: r.note, length: numText(r.length), width: numText(r.width), heading: numText(r.heading), at: [r.lon, r.lat],
  }, r.tag);
}

/** 分類が、その分類と同じか下にあるか。 */
const atOrBelow = (kind: string, top: string): boolean => {
  const mine = pathOf(kind);
  return pathOf(top).every((n, i) => mine[i] === n);
};

/** 一致した対象物の継続の分類: AI の言う分類が前の記録と同じか細かいとき、前の記録の分類が分類体系にないときは AI の分類。ほかは前の記録のまま。 */
const matchedKind = (was: string, said: string, kinds: string[]): string => (isKind(kinds, said) && (atOrBelow(said, was) || !isKind(kinds, was)) ? said : was);

/** 一致した対象物の継続のフォーム（AI の位置・大きさで。活動・備考は、AI になければ前の記録のもの）。 */
export function formOfMatch(c: Rec, r: AiResult, kinds: string[]): Form {
  const f = formOf(c, "source");
  return openedWith({
    ...f, kind: matchedKind(c.kind, r.kind, kinds), at: [r.lon, r.lat], length: numText(r.length) || f.length, width: numText(r.width) || f.width,
    heading: numText(r.heading) || f.heading, activity: r.activity || f.activity, note: r.note || f.note,
  }, r.tag);
}

/** 新規の結果のフォームに出す同一候補（一覧にある対象物だけ）。 */
export function candidatesOf(r: AiResult, carried: Carried[]): Candidate[] {
  return (r.options ?? []).flatMap((o) => {
    const c = carried.find((x) => x.objectId === o.object);
    return c ? [{ ...c, distance: o.distance, reasons: o.reasons, here: false }] : [];
  });
}

// ---- 画像 --------------------------------------------------------------------------------------------

/** 対象物の、AI が見つけた位置・大きさ（一致していなければそのまま）。 */
export function placeOf<T extends Pick<Rec, "lon" | "lat" | "length" | "width" | "heading">>(c: T, r: AiResult | undefined): T {
  return r ? { ...c, lon: r.lon, lat: r.lat, length: r.length ?? c.length, width: r.width ?? c.width, heading: r.heading ?? c.heading } : c;
}

export const nameOf = (r: AiResult): string => (r.kind || r.name ? titleOf(r.kind, r.name) : r.called || r.cls || "AI 新規");

/** 「画像を見る」に置くものへ AI の結果を（一致した対象物は AI の位置に、確かなものは緑。新規は紫）。 */
export function boardWith(b: Board, got: Around, ai: Ai | null): Board {
  if (!ai) return b;
  const things = new Map(got.carried.map((c) => [c.id, c.objectId]));
  return {
    ...b,
    carried: b.carried.map((m): Mark => {
      const r = ai.matched.get(things.get(m.id) ?? "");
      if (!r) return m;
      const label = r.sure ? m.label : `${m.label}・AI ${scoreText(r.score)}`.trim();
      return ai.can ? { ...placeOf(m, r), state: "在", ai: r.sure ? "sure" : "match", ring: r.ring, label } : { ...m, ai: r.sure ? "sure" : "match", label };
    }),
    found: ai.fresh.map((r): Mark => ({
      id: r.tag, lon: r.lon, lat: r.lat, length: r.length, width: r.width, heading: r.heading, state: "在", ring: r.ring,
      label: ai.fresh.length <= 300 ? `${nameOf(r)}・AI ${scoreText(r.score)}`.trim() : "",
    })),
  };
}
