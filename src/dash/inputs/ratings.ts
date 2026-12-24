// 画像の評価の「評価」と「可視率」の連動と、保存する行の決め方。DOM なし（単体テストが読む）。
// 決まりは MIKAGE の観測記録の「評価…」と同じ（QGIS_SKYWATCH の core/image_reviews.py の fits・visible_for・rating_for。
// tsudo 2026-12-18: 可にしたら 100%、50% にしたら一部。人が選んだときだけで、保存済み・案の値はそのまま出す）。

export const GOOD = "可";
export const PART = "一部";
export const BAD = "不可";

export interface Rated {
  key: string;
  name: string;
  rating: string;
  visible: number | null;
  reasons: string[];
  note: string;
  saved: boolean;
  /** 不可範囲からの案（評価を押して確かめるか、保存するまで）。 */
  draft: boolean;
  /** 評価に出す地域の基準に合わない地名（「基準外も表示」で読んだ行）。 */
  outside?: boolean;
}

/** 可視率が評価に合うか（可は 100%、一部は 10〜90%、不可は 0〜90%）。 */
export function fits(rating: string, visible: number | null): boolean {
  if (visible === null) return false;
  if (rating === GOOD) return visible === 100;
  if (rating === PART) return visible >= 10 && visible <= 90;
  return rating === BAD && visible <= 90;
}

/** 評価を選んだあとの可視率（合っていればそのまま。可は 100%、不可は 0%、一部は — で人が選ぶ）。 */
export function visibleFor(rating: string, visible: number | null): number | null {
  if (!rating || fits(rating, visible)) return visible;
  return rating === GOOD ? 100 : rating === BAD ? 0 : null;
}

/** 可視率を選んだあとの評価（合っていればそのまま。100% は可、10〜90% は一部、0% は不可）。 */
export function ratingFor(visible: number | null, rating: string): string {
  if (visible === null || fits(rating, visible)) return rating;
  return visible === 100 ? GOOD : visible === 0 ? BAD : PART;
}

/** 評価を押した（同じ評価をもう一度押すと外す。案は、1 度目で確かめる）。 */
export function pressRating<T extends Rated>(r: T, rating: string): T {
  if (r.draft && r.rating === rating) return { ...r, draft: false, visible: visibleFor(rating, r.visible) };
  const next = r.rating === rating ? "" : rating;
  return { ...r, draft: false, rating: next, visible: visibleFor(next, r.visible) };
}

/** 可視率を選んだ。 */
export function pickVisible<T extends Rated>(r: T, visible: number | null): T {
  const rating = ratingFor(visible, r.rating);
  return { ...r, draft: r.draft && rating === r.rating, visible, rating };
}

const values = (r: Rated) => JSON.stringify([r.rating, r.visible, r.reasons, r.note]);
export const changed = (r: Rated, before: Rated | undefined): boolean => !before || values(r) !== values(before);

/** 「基準外も表示」を押していないときも並べる行（基準に合う・評価がある・書きかけの行）。 */
export const seen = (r: Rated, before: Rated | undefined): boolean => !r.outside || r.rating !== "" || changed(r, before);

/** 保存で書く行（評価のある行のうち直したもの・案と、保存済みで評価を外した行（消える））。 */
export function toSave<T extends Rated>(rows: T[], before: T[]): T[] {
  const was = new Map(before.map((r) => [r.key, r]));
  return rows.filter((r) => (r.rating ? changed(r, was.get(r.key)) || was.get(r.key)?.draft : r.saved));
}

/** 書きかけの行（開いたときから直した行。案を押して確かめた行も）。 */
export function unsaved<T extends Rated>(rows: T[], before: T[]): T[] {
  const was = new Map(before.map((r) => [r.key, r]));
  return rows.filter((r) => changed(r, was.get(r.key)) || r.draft !== was.get(r.key)?.draft);
}

/** 開き直した行に、書きかけを戻す（書きかけのない行は開き直した値）。 */
export function restore<T extends Rated>(rows: T[], kept: T[]): T[] {
  const left = new Map(kept.map((r) => [r.key, r]));
  return rows.map((r) => {
    const k = left.get(r.key);
    return k ? { ...r, rating: k.rating, visible: k.visible, reasons: k.reasons, note: k.note, draft: k.draft } : r;
  });
}

/** 理由・メモはあるが評価のない行（MIKAGE は評価のある行だけを保存する）。 */
export const unrated = <T extends Rated>(rows: T[]): T[] => rows.filter((r) => !r.rating && !r.saved && (r.reasons.length > 0 || r.note.trim() !== ""));

/** 保存したあとの行（評価がなくて保存していない行の理由・メモは残す。ok でなければ、書けなかった行の直した値も残す）。 */
export function afterSave<T extends Rated>(saved: T[], rows: T[], ok = true): T[] {
  if (!ok) {
    const now = new Map(saved.map((r) => [r.key, r]));
    return restore(saved, rows.filter((r) => changed(r, now.get(r.key))));
  }
  const left = new Map(unrated(rows).map((r) => [r.key, r]));
  return saved.map((r) => {
    const kept = r.saved ? undefined : left.get(r.key);
    return kept ? { ...r, reasons: kept.reasons, note: kept.note } : r;
  });
}
