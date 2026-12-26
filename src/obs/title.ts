// 対象物を 1 つの文字で言うときの決まり: いちばん細かい分類名(名前)（「いずも型(かが)」）。
// MIKAGE の core/obs/thing_title.py と同じ決め方（通報・観測記録の地図・報告書の地図・書き出しと、ここの地図の名札）。
// 種別の列が隣にある一覧・表は、名前だけのまま。
// 「改良型」のように、それだけでは何の型か分からない分類は、上の分類の名前を付けて「〇〇級 改良型(名前)」。どの階層をそう呼ぶかは
// 分類体系の「上の分類名も表示」（TBL_TAXONOMY の PARENT_NAME_LEVELS）。ページが分類体系を読んだら setClassNames で入れる（dash/masters.ts）。

/** 名前を付けずに記録した対象物の名前（MIKAGE が入れる）。 */
const NAMELESS = "対象物";

/** 分類の道（「船舶 > 貨物船」→ ["船舶", "貨物船"]）。 */
export const pathOf = (kind: string): string[] => String(kind ?? "").split(/\s*[>›＞]\s*/).map((s) => s.trim()).filter(Boolean);

/** 上の分類の名前を前に付ける（もう入っている名前は付けない: F-15 > F-15J は F-15J）。 */
const joined = (above: string[], own: string): string => above.reduceRight((said, name) => (said.includes(name) ? said : `${name} ${said}`), own);

/** 分類の呼び方を決める、分類の行（大分類からの階層の名前と、そのうち上の分類名も表示する階層）。 */
export interface NamedLevels {
  path: string[];
  levels: string[] | null;
  parentNameLevels?: string[];
}

/** 分類体系の分類の呼び方（分類体系がなければ、どれも自分の名前だけ）。 */
export class ClassNames {
  private levels = new Map<string, { levels: string[]; above: Set<string> }>();
  private any = false;

  constructor(classes: Iterable<NamedLevels> = []) {
    for (const c of classes) {
      if (!c.levels?.length) continue;
      this.levels.set(c.path.join("\n"), { levels: c.levels, above: new Set(c.parentNameLevels ?? []) });
      this.any ||= Boolean(c.parentNameLevels?.length);
    }
  }

  /** 道の depth 番目（0 が大分類）の分類を、上の分類の名前を付けて呼ぶか（階層の名前は、いちばん近い上の分類が決めたもの）。 */
  private withAbove(path: string[], depth: number): boolean {
    for (let d = depth + 1; d > 0; d--) {
      const at = this.levels.get(path.slice(0, d).join("\n"));
      if (at?.levels[depth]) return at.above.has(at.levels[depth]);
    }
    return false;
  }

  /** 分類の名前の前に付ける、上の分類の名前（上の分類の階層もそうなら、さらに上も）。 */
  private above(path: string[]): string[] {
    let depth = path.length - 1;
    while (this.any && depth > 0 && this.withAbove(path, depth)) depth--;
    return path.slice(Math.max(depth, 0), -1);
  }

  /** 分類を 1 語で（「いずも型」「〇〇級 改良型」）。 */
  of(path: string[]): string {
    return path.length ? joined(this.above(path), path[path.length - 1]) : "";
  }

  /**
   * 種別（「船舶 > 護衛艦 > いずも型」）と名前 → 「いずも型(かが)」。自分の名前がない（空・「対象物」・分類の名前のまま）なら分類名だけ、
   * 名前に分類名が入っていれば（「乗用車-12」）分類名の代わりに名前、種別がなければ名前だけ。
   */
  title(kind: string, name: string): string {
    const path = pathOf(kind);
    const own = name.trim();
    const leaf = path.at(-1);
    if (!leaf) return own;
    if (!own || own === NAMELESS || path.includes(own)) return this.of(path);
    return own.includes(leaf) ? joined(this.above(path), own) : `${this.of(path)}(${own})`;
  }
}

let names = new ClassNames();

/** 分類体系を読んだら入れる。 */
export function setClassNames(now: ClassNames): void {
  names = now;
}

/** 種別と名前 → 分類名(名前)（ClassNames の title。読んだ分類体系の呼び方で）。 */
export const titleOf = (kind: string, name: string): string => names.title(kind, name);
