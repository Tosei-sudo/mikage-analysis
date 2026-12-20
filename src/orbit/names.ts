// 衛星名の比べ方（MIKAGE の mikage/core/plan/names.py の計算に要るところを移したもの。決まりは同じ）。
// カタログによって違う衛星名（衛星カタログの「WorldView-3」と画像カタログのセンサーの「WV03」）を、衛星名の対応表
// （satelliteAliases）の別名でつなぐ。名前は文字と数字だけを、大文字小文字を問わずに比べる（WorldView-3 = worldview3）。
// DOM なし（単体テストと Worker が読む）。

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

/** どの名前が 1 つの衛星のものか（衛星名・ID・別名の plain のまとまり）。 */
export class SatelliteNames {
  constructor(readonly groups: Set<string>[] = []) {}

  /** (衛星名, ID, 別名…) の並び → まとまり（別名のないものは足さない）。 */
  static of(entries: Iterable<unknown[]>): SatelliteNames {
    const groups: Set<string>[] = [];
    for (const entry of entries) {
      const names = new Set(entry.map(plain).filter(Boolean));
      if (names.size > 1 && !groups.some((g) => g.size === names.size && [...g].every((n) => names.has(n)))) groups.push(names);
    }
    return new SatelliteNames(groups);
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
}

export const NO_NAMES = new SatelliteNames();
