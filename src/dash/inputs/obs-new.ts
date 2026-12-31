// 入力「観測記録の作成」の決まり（窓口の答えの形・分類の段・フォームの値・画像の印・切り出しの問い）。DOM なし（単体テストが読む）。
// 測る・確かめる・書くのは MIKAGE（QGIS_SKYWATCH の mikage/core/dash_inputs/obs_new.py）。
import { pathOf, titleOf } from "../../obs/title";
import type { Board, Mark, Place } from "../recording";
import type { ViewQuery } from "../views";

/** 記録（窓口の record_value と、場所・大きさ・画素）。 */
export interface Rec {
  id: string;
  objectId: string;
  name: string;
  kind: string;
  activity: string;
  confidence: string;
  quantity: number | null;
  note: string;
  present: boolean;
  /** 不可の理由（"" は不可でない）。 */
  unseen: string;
  imageId: string;
  imageTime: number | null;
  updatedAt: number | null;
  lon: number;
  lat: number;
  length: number | null;
  width: number | null;
  heading: number | null;
  file: string;
  px: number | null;
  py: number | null;
  building: string;
  by: string;
  mine: boolean;
  review: string;
}

/** 前後の画像の対象物（前か後の画像の、いちばん近い記録）。 */
export interface Carried extends Rec {
  side: "before" | "after";
  imageName: string;
  satellite: string;
  /** この画像の不可範囲の中ならその理由（"" は外）。 */
  area: string;
  /** 分類なし（まとめて継続できない）。 */
  unclassed: boolean;
  /** 結合画像: 場所のあるシーンの画像 ID。 */
  scene?: string;
}

export interface WorkRow {
  image: string;
  name: string;
  time: number | null;
  who: string;
  status: string;
  since: number | null;
  mine: boolean;
}
/** 担当（on: 分担の表があり、担当を取る設定）。 */
export interface WorkState {
  on: boolean;
  shared: boolean;
  /** 自分の担当の状態（"" はなし）。 */
  mine: string;
  holders: WorkRow[];
  /** 自分のほかの画像の担当（完了していないもの）。 */
  open: WorkRow[];
  why: string;
}

export interface Around {
  image: { id: string; name: string; time: number | null; satellite: string; scenes: number; ids: string[]; qgis: boolean };
  recordId: string;
  confidence: string | null;
  work: WorkState;
  /** 選べる分類（「船舶 > 貨物船」の並び）。 */
  kinds: string[];
  records: Rec[];
  carried: Carried[];
  more: number;
  /** この画像の欠け（黒い所・画像の外）にあって出していない数。 */
  gap: number;
  gapWhy: string;
  areas: { id: string; ring: Place[]; unseen: string; note: string }[];
  keeps: { unseen: boolean; quantity: boolean; building: boolean };
}

export interface KindInfo {
  kind: string;
  /** 分類がまだ足りないわけ（"" は足りている）。 */
  problem: string;
  activities: string[];
  /** 活動がこの分類（か上の段）のもの。false は既定の活動。 */
  own: boolean;
  members: string[];
  /** 個体の欄の名前（「艦名」など。"" は個体のない分類）。 */
  nameLabel: string;
}

export interface Candidate extends Rec {
  distance: number;
  reasons: string[];
  imageName: string;
  /** この画像に記録済み。 */
  here: boolean;
}

export interface Measured {
  lon: number;
  lat: number;
  length: number | null;
  heading: number | null;
  width: number | null;
  candidates: Candidate[];
  /** 不可範囲の中ならその理由。 */
  area: string;
  building: { id: string; label: string } | null;
}

export interface Finding {
  check: string;
  label: string;
  text: string;
  records: string[];
  lon: number | null;
  lat: number | null;
}
/** 点検で継続にする AI の一致。 */
export interface Settled {
  object: string;
  record: string;
  tag: string;
  name: string;
  kind: string;
  score: number | null;
  distance: number;
  lon: number;
  lat: number;
  text: string;
}
export interface Checked {
  matches?: Settled[];
  /** 点検をやり直したわけ。 */
  note?: string;
  findings: Finding[];
  skipped: string[];
  own: number;
  summary: string;
}

export type Seen = "present" | "gone" | "unseen";
export const SEEN_WORD: Record<Seen, string> = { present: "在", gone: "消失", unseen: "不可" };

// ---- 分類 ------------------------------------------------------------------------------------------

/** 分類を段ごとに（選んだ道の次の段まで）。[{options: その段の名前, chosen}]。 */
export function levelsOf(kinds: string[], kind: string): { options: string[]; chosen: string }[] {
  const paths = kinds.map(pathOf);
  const now = pathOf(kind);
  const out: { options: string[]; chosen: string }[] = [];
  for (let i = 0; i <= now.length; i++) {
    const below = paths.filter((p) => p.length > i && now.slice(0, i).every((x, k) => p[k] === x));
    const options = [...new Set(below.map((p) => p[i]))];
    if (!options.length) break;
    out.push({ options, chosen: now[i] ?? "" });
  }
  return out;
}

/** 段 i で name を選んだ分類（もう一度押したら、その段から外す）。 */
export function kindAt(kind: string, i: number, name: string): string {
  const now = pathOf(kind);
  return [...now.slice(0, i), ...(now[i] === name ? [] : [name])].join(" > ");
}

// ---- フォーム ----------------------------------------------------------------------------------------

export interface Form {
  kind: string;
  object: string;
  activity: string;
  confidence: string;
  length: string;
  width: string;
  heading: string;
  quantity: string;
  note: string;
  seen: Seen;
  reason: string;
  building: { id: string; label: string } | null;
  /** 場所（null はまだ）。 */
  at: Place | null;
  /** 継続する対象物（ほかの画像の記録）。 */
  source: Rec | null;
  /** 直すこの画像の記録。 */
  edit: Rec | null;
  /** 直す記録の場所を測り直した。 */
  move: boolean;
  /** もとにした AI の結果の札（"" は人だけの記録）。 */
  found: string;
  /** 開いたときの中身（AI の結果から開いたとき。変えたかを見るため）。 */
  opened: string;
}

/** 空のフォーム（種別・活動・確度は前の記録のものを引き継ぐ: 観測記録のドックと同じ）。 */
export const blank = (last: { kind: string; activity: string; confidence: string }): Form => ({
  ...last, object: "", length: "", width: "", heading: "", quantity: "", note: "", seen: "present", reason: "", building: null, at: null, source: null, edit: null, move: false,
  found: "", opened: "",
});

/** 数の欄（測った値は小数 1 桁）。 */
export const numText = (v: number | null): string => (v === null || !Number.isFinite(v) ? "" : String(Math.round(v * 10) / 10));

/** 記録のフォーム（継続: ほかの画像の記録から、直す: この画像の記録から）。 */
export function formOf(r: Rec, how: "source" | "edit"): Form {
  return {
    kind: r.kind, object: r.name, activity: r.activity, confidence: r.confidence, length: numText(r.length), width: numText(r.width), heading: numText(r.heading),
    quantity: r.quantity === null ? "" : String(r.quantity), note: r.note, building: r.building ? { id: r.building, label: r.building } : null, at: [r.lon, r.lat],
    seen: how === "source" || r.present ? "present" : r.unseen ? "unseen" : "gone", reason: how === "edit" ? r.unseen : "",
    source: how === "source" ? r : null, edit: how === "edit" ? r : null, move: false, found: "", opened: "",
  };
}

/** AI の結果から開いたフォームに（開いたままなら、入力中とみなさない）。 */
export const openedWith = (f: Form, found: string): Form => {
  const now = { ...f, found, opened: "" };
  return { ...now, opened: JSON.stringify(now) };
};

/** 測った値を入れる（1 点なら場所だけ。建物は、まだなければ中にあるもの）。 */
export function withMeasured(f: Form, m: Measured): Form {
  const size = m.length === null ? {} : { length: numText(m.length), heading: numText(m.heading), ...(m.width === null ? {} : { width: numText(m.width) }) };
  return { ...f, ...size, at: [m.lon, m.lat], building: f.building ?? m.building, move: f.edit !== null };
}

/** 同一候補を選んだ: その対象物の継続に（測った場所・大きさと、入れてある活動・確度・備考は残す）。 */
export function asSame(f: Form, c: Rec): Form {
  const from = formOf(c, "source");
  return {
    ...from, at: f.at, length: f.length || from.length, width: f.width || from.width, heading: f.heading || from.heading,
    activity: f.kind === c.kind && f.activity ? f.activity : from.activity, note: f.note || from.note, building: f.building ?? from.building, found: f.found,
  };
}

/** 捨てたら惜しいものが入っているか（種別・活動・確度は前の記録のものなので数えない）。 */
export function isTyped(f: Form): boolean {
  if (f.opened) return JSON.stringify({ ...f, opened: "" }) !== f.opened;
  if (f.edit || f.source) {
    const was = formOf((f.edit ?? f.source)!, f.edit ? "edit" : "source");
    return f.move || JSON.stringify(f) !== JSON.stringify(was);
  }
  return Boolean(f.at || f.object || f.note || f.length || f.width || f.heading || f.quantity);
}

/** 記録の中身（窓口の save の本体。画像・画素・聞き返しの答えのほか）。 */
export function bodyOf(f: Form): Record<string, unknown> {
  const gone = f.seen !== "present";
  return {
    lon: f.at?.[0], lat: f.at?.[1], seen: f.seen, ...(f.seen === "unseen" && f.reason ? { reason: f.reason } : {}),
    values: {
      kind: f.kind, object: f.object.trim(), activity: gone ? "" : f.activity, confidence: f.confidence, note: f.note, length: f.length.trim(), width: f.width.trim(),
      heading: f.heading.trim(), quantity: f.quantity.trim(), building: f.building?.id ?? "",
    },
    ...(f.source ? { source: f.source.id } : {}),
    ...(f.found && !f.edit && !gone ? { found: f.found } : {}),
    ...(f.edit ? { edit: f.edit.id, updatedAt: f.edit.updatedAt, ...(f.move ? { move: true } : {}) } : {}),
  };
}

/** 分類を選び直したあとの活動: 選んだ分類に活動が決まっていて、その中にないものだけ外す（QGIS の観測記録と同じ）。 */
export function fitActivity(f: Form, info: KindInfo): Form {
  return info.kind === f.kind && info.own && f.activity && !info.activities.includes(f.activity) ? { ...f, activity: "" } : f;
}

/** 保存できないわけ（"" は保存できる）。 */
export function whyNot(f: Form, info: KindInfo | null): string {
  if (!f.at) return "場所なし";
  if (!f.kind) return "分類を選択";
  if (info && info.kind === f.kind && info.problem) return info.problem;
  const bad = ([["長さ", f.length], ["幅", f.width], ["向き", f.heading]] as const).find(([, v]) => v.trim() && !Number.isFinite(Number(v.normalize("NFKC"))));
  if (bad) return `${bad[0]}は数値で入力`;
  if (f.quantity.trim() && !(Number.isInteger(Number(f.quantity.normalize("NFKC"))) && Number(f.quantity.normalize("NFKC")) >= 1)) return "数量は 1 以上の整数で入力";
  return "";
}

// ---- 画像の印 ----------------------------------------------------------------------------------------

const stateOf = (r: Rec): Mark["state"] => (r.present ? "在" : r.unseen ? "不可" : "消失");
const num = (v: string): number | null => (v.trim() && Number.isFinite(Number(v.normalize("NFKC"))) ? Number(v.normalize("NFKC")) : null);

export const markOf = (r: Rec, more = ""): Mark => ({
  id: r.id, lon: r.lon, lat: r.lat, length: r.length, width: r.width, heading: r.heading, state: stateOf(r),
  label: [titleOf(r.kind, r.name), r.present ? r.activity : stateOf(r), more].filter(Boolean).join(" "),
});

/** 入力中の形（場所がなければ null）。 */
export function formMark(f: Form): Mark | null {
  if (!f.at) return null;
  const word = f.kind || f.object ? titleOf(f.kind, f.object) : "";
  return {
    id: "", lon: f.at[0], lat: f.at[1], length: num(f.length), width: num(f.width), heading: num(f.heading), state: SEEN_WORD[f.seen] as Mark["state"],
    label: [f.edit ? "編集" : f.source ? "継続" : "新規", word].filter(Boolean).join(": "),
  };
}

/** 書いた記録を、読み直しを待たずに一覧へ（同じ記録は置き換え、その対象物は「前後の画像の対象物」から外す）。 */
export function withWritten(a: Around, wrote: Rec[]): Around {
  const now = new Map(wrote.map((r) => [r.id, r]));
  const things = new Set(wrote.map((r) => r.objectId));
  const had = new Set(a.records.map((r) => r.id));
  return {
    ...a,
    records: [...wrote.filter((r) => !had.has(r.id)), ...a.records.map((r) => now.get(r.id) ?? r)],
    carried: a.carried.filter((c) => !things.has(c.objectId)),
  };
}

/** 「画像を見る」に置くもの（day: 撮像日時 → 短い日付）。 */
export function boardOf(a: Around, f: Form, day: (ms: number) => string): Board {
  return {
    ids: a.image.ids, records: a.records.map((r) => markOf(r)), carried: a.carried.map((c) => markOf(c, c.imageTime === null ? "" : day(c.imageTime))),
    found: [], areas: a.areas, form: formMark(f), open: f.edit?.id ?? f.source?.id ?? f.found,
  };
}

// ---- 前後の画像の対象物 --------------------------------------------------------------------------------

/** 切り出しの広さ（m）: 長さの 2.5 倍（60〜1,000 m）、長さがなければ 150 m。 */
export const spanOf = (r: Pick<Rec, "length">): number => (r.length && r.length > 0 ? Math.min(1000, Math.max(60, Math.round(r.length * 2.5))) : 150);

/** 前後の画像と、この画像の同じ場所（at: AI が見つけた所）の切り出し（部品「対象物の流れ」の chip）。 */
export function chipsOf(c: Carried, image: Around["image"], size: number, at: Pick<Rec, "lon" | "lat"> = c): { then: ViewQuery; now: ViewQuery } {
  const span = spanOf(c);
  const placeOf = (p: Pick<Rec, "lon" | "lat">) => ({ lon: Number(p.lon.toFixed(7)), lat: Number(p.lat.toFixed(7)), span, size });
  const place = placeOf(c);
  return {
    then: { image: c.imageId, name: c.imageName && c.imageName !== c.imageId ? c.imageName : null, ...place, ...(c.file && c.px !== null && c.py !== null ? { file: c.file, px: c.px, py: c.py } : {}) },
    now: { image: c.scene || image.id, name: !c.scene && image.name !== image.id ? image.name : null, ...placeOf(at) },
  };
}

/** 並び: 不可範囲の外 → 中（中のものは、まとめて継続・消失にしない: MIKAGE の「すべて継続」と同じ）。 */
export const inOrder = (list: Carried[]): Carried[] => [...list.filter((c) => !c.area), ...list.filter((c) => c.area)];
/** 「すべて選択」で選ぶもの。 */
export const easy = (list: Carried[]): Carried[] => list.filter((c) => !c.area && !c.unclassed);

/** 担当の言葉。 */
export function workText(w: WorkState): string {
  if (!w.on) return "";
  if (w.why) return w.why;
  if (w.mine) return w.mine === "保留" ? "自分が担当（保留中）" : "自分が担当中";
  const others = w.holders.filter((h) => !h.mine).map((h) => h.who);
  return others.length ? `担当 ${others.join("・")}` : "担当者なし（記録すると自分の担当になる）";
}
