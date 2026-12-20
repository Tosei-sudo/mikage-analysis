// 年間撮像上限のチームの配分（MIKAGE の mikage/core/request/shares.py のうち読むところ）: 表の行（TBL_QUOTA_SHARE）→ 配分。DOM なし。
import { type Day, dayOfText, jstDay, plain, text } from "./py";

/** チームのないもの（未配分）の言い方。 */
export const UNSHARED_WORD = "未配分";

/** チームの名前の比べ方（大文字小文字と前後の空白を見ない）。 */
export const teamKey = (name: unknown): string => text(name).trim().toLowerCase();

/** 表の 1 行: あるチームの、ある上限の年の枚数。 */
export interface TeamShare {
  sensor: string;
  mode: string;
  /** 上限の年の最初の日。 */
  year: Day;
  team: string;
  share: number;
  note: string;
  objectId: number | null;
}

/** その上限（センサー・モードを英数字で比べる）と年の配分か。 */
export const shareIs = (s: TeamShare, sensor: string, mode: string, year: Day): boolean =>
  plain(s.sensor) === plain(sensor) && plain(s.mode) === plain(mode) && s.year === year;

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 0 以上の整数（数か数の文字。四捨五入）。空や数でないものは null。 */
export function whole(v: unknown): number | null {
  let x = v;
  if (typeof x === "string") {
    const t = x.trim();
    if (!t) return null;
    const n = Number(t);
    if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t) && !/^[+-]?(inf|infinity|nan)$/i.test(t)) return null;
    x = n;
  }
  if (!isNumber(x) || x < 0) return null;
  return Math.floor(x + 0.5);
}

/** 年の最初の日（YEAR_START: 「2026-04-01」の文字か、ms の日時の JST の日）。読めなければ null。 */
export function yearOf(v: unknown): Day | null {
  if (isNumber(v)) return jstDay(v);
  return dayOfText(v);
}

/** 行の値（表の名前で）の配分。センサー・年・チームがなければ null。 */
export function shareOf(a: Record<string, unknown>, f: Record<string, string>, oid = "OBJECTID"): TeamShare | null {
  const sensor = text(a[f.sensor]).trim();
  const team = text(a[f.team]).trim();
  const year = yearOf(a[f.yearStart]);
  if (!sensor || !team || year === null) return null;
  return {
    sensor, mode: text(a[f.mode]).trim(), year, team, share: whole(a[f.share]) ?? 0, note: text(a[f.note]).trim(),
    objectId: isNumber(a[oid]) ? Math.trunc(a[oid] as number) : null,
  };
}

/** 表の行の配分。同じ上限の年の同じチームの 2 行目からは除く（problems に）。 */
export function sharesOf(rows: Iterable<Record<string, unknown>>, f: Record<string, string>, problems: string[] = [], oid = "OBJECTID"): TeamShare[] {
  const found = [...rows].map((a) => shareOf(a, f, oid)).filter((s): s is TeamShare => s !== null);
  const sorted = found.map((s, i) => ({ s, i })).sort((p, q) => (p.s.objectId ?? Infinity) - (q.s.objectId ?? Infinity) || p.i - q.i);
  const out: TeamShare[] = [];
  const seen = new Set<string>();
  for (const { s } of sorted) {
    const key = [plain(s.sensor), plain(s.mode), s.year, teamKey(s.team)].join("\n");
    if (seen.has(key)) {
      problems.push(`チームの配分「${s.sensor}（${s.mode || "全モード"}）${s.team}」の行が 2 つ以上（先の行を使う）`);
      continue;
    }
    seen.add(key);
    out.push(s);
  }
  return out;
}
