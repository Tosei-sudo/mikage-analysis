// 衛星名の比べ方（MIKAGE の mikage/core/plan/names.py の計算に要るところを移したもの。決まりは同じ）。
// カタログによって違う衛星名（衛星カタログの「WorldView-3」と画像カタログのセンサーの「WV03」）を、衛星名の対応表
// （satelliteAliases）の別名でつなぐ。名前は文字と数字だけを、大文字小文字を問わずに比べる（WorldView-3 = worldview3）。
// 対応表の種別（その名前の画像の種別。光学と IR の両方を積む衛星: K3A は光学・K3A-IR は IR）は kindOf。
// DOM なし（単体テストと Worker が読む）。
import { kinds } from "./kinds";

/** Python の str.isalnum に近い判定（文字・数字。日本語の文字も数える）。 */
const ALNUM = /[\p{L}\p{N}]/u;

/** 文字と数字だけの小文字: WorldView-3 → worldview3。 */
export function plain(s: unknown): string {
  let out = "";
  for (const ch of String(s ?? "").toLowerCase()) if (ALNUM.test(ch)) out += ch;
  return out;
}

const SEPARATORS = /[,、，;；\r\n]+/;

/** 別名の値（「WV03, WV3」。カンマ・、・セミコロンの区切り）の名前（空は除く、重ねない）。 */
export function aliasesOf(value: unknown): string[] {
  if (value === null || value === undefined || typeof value === "boolean" || (typeof value === "object" && !Array.isArray(value))) return [];
  const items = Array.isArray(value) ? value : String(value).split(SEPARATORS);
  const out: string[] = [];
  for (const item of items) {
    const text = String(item).trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

const words = (s: unknown): string => [...String(s ?? "").toLowerCase()].map((ch) => (ALNUM.test(ch) ? ch : " ")).join("").split(/\s+/).filter(Boolean).join(" ");

/** 画像のセンサーの値が衛星のものか（MIKAGE の names_satellite）。 */
export function namesSatellite(value: unknown, names: Set<string>, written: readonly unknown[] = []): boolean {
  const s = plain(value);
  if (!s) return false;
  if (names.has(s)) return true;
  const w = words(value);
  for (const x of written) {
    const ww = words(x);
    if (ww && (w === ww || w.startsWith(`${ww} `))) {
      const rest = w.slice(ww.length).split(" ").filter(Boolean);
      if (!(rest.length && /\p{Nd}/u.test(ww[ww.length - 1]) && /\p{L}/u.test(rest[0][0]) && rest[0].length === 1)) return true;
    }
  }
  for (const n of names) if (n && s.startsWith(n) && s.length > n.length && /\p{L}/u.test(n[n.length - 1]) && /^\p{Nd}+$/u.test(s.slice(n.length))) return true;
  return false;
}

/** どの名前が 1 つの衛星のものか（衛星名・ID・別名の plain のまとまり）と、別名の種別（書いたままの組。種別のある別名だけ）。 */
export class SatelliteNames {
  constructor(readonly groups: Set<string>[] = [], readonly kinds: readonly (readonly [string, string])[] = []) {}

  /** (衛星名, ID, 別名…) の並び → まとまり（別名のないものは足さない）。kinds: 別名と種別の組（同じ組は 1 つに）。 */
  static of(entries: Iterable<unknown[]>, kinds: readonly (readonly [string, string])[] = []): SatelliteNames {
    const groups: Set<string>[] = [];
    for (const entry of entries) {
      const names = new Set(entry.map(plain).filter(Boolean));
      if (names.size > 1 && !groups.some((g) => g.size === names.size && [...g].every((n) => names.has(n)))) groups.push(names);
    }
    const said = kinds.filter(([n, k], i) => plain(n) && k.trim() && kinds.findIndex(([m, l]) => m === n && l === k) === i);
    return new SatelliteNames(groups, said);
  }

  get size(): number {
    return this.groups.length;
  }

  /** values の plain な名前と、それが指す衛星のすべての名前（つないで広げない）。 */
  expand(...values: unknown[]): Set<string> {
    const given = new Set(values.map(plain).filter(Boolean));
    const out = new Set(given);
    for (const g of this.groups) if ([...given].some((n) => g.has(n))) for (const n of g) out.add(n);
    return out;
  }

  /** 2 つの名前が 1 つの衛星のものか。 */
  same(a: unknown, b: unknown): boolean {
    const pa = plain(a);
    const pb = plain(b);
    if (!pa || !pb) return false;
    return pa === pb || this.groups.some((g) => g.has(pa) && g.has(pb));
  }

  /**
   * 画像カタログのセンサーの名前の種別（MIKAGE の kind_of）: 同じ別名の種別、対応表にない名前はそれで始まるいちばん長い別名の
   * 種別（「K3A-IR 2」は「K3A-IR」）。種別がない・いくつもあるときは null。
   */
  kindOf(value: unknown): string | null {
    const p = plain(value);
    if (!p || !this.kinds.length) return null;
    let found = this.kinds.filter(([n]) => plain(n) === p);
    if (!found.length && this.groups.some((g) => g.has(p))) return null;
    if (!found.length) {
      const near = this.kinds.filter(([n]) => namesSatellite(value, new Set([plain(n)]), [n]));
      const size = Math.max(0, ...near.map(([n]) => plain(n).length));
      found = near.filter(([n]) => plain(n).length === size);
    }
    const names = new Set(found.map(([, k]) => kinds().ofText(k).name));
    return names.size === 1 ? [...names][0] : null;
  }
}

export const NO_NAMES = new SatelliteNames();
