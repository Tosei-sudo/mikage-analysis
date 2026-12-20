// 衛星の種別（設定ファイルの satelliteKinds。MIKAGE の mikage/core/plan/kinds.py の計算に要るところを移したもの。決まりは同じ）。
// 衛星の種別は衛星カタログの種別の値（SENSOR_TYPE）から: その名前の種別、なければ match の当たる最初の種別（衛星カタログの
// sarPattern は雲に止められない種別の match の代わり）、なければ match のない最初の種別（既定は光学）。
// 種別ごとに日照のあるときだけ撮るか（daylight）と雲に地面を隠されるか（clouds。でなければレーダー: SAR）。
// 使っている種別は設定ファイルを読んだときに決める（setKinds）。DOM なし（単体テストと Worker が読む）。

/** どの種別でもよい依頼の種別。 */
export const ANY_KIND = "任意";
/** 名前の長さの上限（依頼の KIND は TEXT(16)）。 */
export const NAME_LIMIT = 16;

const nfkc = (v: unknown) => String(v ?? "").normalize("NFKC");
const fold = (v: string) => v.toLowerCase();
const isAscii = (v: string) => /^[\x00-\x7f]*$/.test(v);

/** satelliteKinds の 1 つ。 */
export class SatelliteKind {
  constructor(
    readonly name: string,
    /** 衛星カタログの種別の値に当たればこの種別（null: 名前か、ほかの種別として）。 */
    readonly match: RegExp | null = null,
    /** 文での呼び方（名前も数える）。 */
    readonly words: readonly string[] = [],
    /** 日照のあるときだけ撮る。 */
    readonly daylight = true,
    /** 雲に地面を隠される。 */
    readonly clouds = true,
    /** 英語の名前。 */
    readonly en = "",
  ) {}

  /** 雲に止められない: SAR。 */
  get radar(): boolean {
    return !this.clouds;
  }
}

const OPTICAL = new SatelliteKind("光学", null, ["光学", "可視", "可視光", "optical", "パンクロ", "マルチスペクトル", "カラー画像"], true, true, "Optical");
const SAR = new SatelliteKind("SAR", /SAR|radar|レーダ/i, ["SAR", "レーダー", "レーダ", "合成開口", "合成開口レーダー", "radar"], false, false, "SAR");
const IR = new SatelliteKind("IR", /赤外|サーマル|(?<![A-Za-z])(?:T|LW|MW)?IR(?![A-Za-z])|thermal|infrared/i,
  ["IR", "赤外", "赤外線", "熱赤外", "熱赤外線", "サーマル", "thermal", "infrared"], false, true, "IR");
/** satelliteKinds がないときの種別。 */
export const BUILT_IN: readonly SatelliteKind[] = [OPTICAL, SAR, IR];

/** 種別の並び。 */
export class SatelliteKinds {
  constructor(readonly items: readonly SatelliteKind[] = BUILT_IN) {}

  get names(): string[] {
    return this.items.map((k) => k.name);
  }

  /** その名前の種別（NFKC・大文字小文字を問わない。なければ null）。 */
  named(name: unknown): SatelliteKind | null {
    const n = fold(nfkc(name).trim());
    return n ? this.items.find((k) => fold(nfkc(k.name)) === n) ?? null : null;
  }

  /** 種別の値がどれでもない衛星の種別: match のない最初、なければ最初。 */
  get other(): SatelliteKind {
    return this.items.find((k) => k.match === null) ?? this.items[0];
  }

  /** 雲に止められない最初の種別（SAR）。 */
  get radar(): SatelliteKind | null {
    return this.items.find((k) => k.radar) ?? null;
  }

  /** 衛星カタログの種別の値（「SAR」「光学」「熱赤外」、null）の種別。 */
  ofText(text: unknown, sarPattern: RegExp | null = null): SatelliteKind {
    if (typeof text !== "string" || !text.trim()) return this.other;
    return this.named(text) ?? this.matched(text, sarPattern) ?? this.other;
  }

  /** match（レーダーは sarPattern があればそれ）が当たる最初の種別（なければ null）。 */
  matched(text: unknown, sarPattern: RegExp | null = null): SatelliteKind | null {
    const t = nfkc(text);
    const radar = this.radar;
    for (const k of this.items) {
      const pattern = sarPattern !== null && k === radar ? sarPattern : k.match;
      if (pattern !== null && pattern.test(t)) return k;
    }
    return null;
  }

  /** SAR かどうかだけ分かる衛星の種別: レーダー、なければほかの種別。 */
  ofFlag(sar: boolean): SatelliteKind {
    return sar ? this.radar ?? this.other : this.other;
  }

  /** 依頼の種別: 任意と種別。 */
  requestKinds(): string[] {
    return [ANY_KIND, ...this.names];
  }
}

export const DEFAULT_KINDS = new SatelliteKinds();

/** 設定ファイルの satelliteKinds → 種別（使えるものがなければ既定。理由は problems に）。 */
export function satelliteKindsOf(value: unknown, problems: string[] = []): SatelliteKinds {
  if (!Array.isArray(value) || !value.length) {
    problems.push("satelliteKinds は種別（name・match・words・daylight・clouds・en）の配列で指定");
    return DEFAULT_KINDS;
  }
  const out: SatelliteKind[] = [];
  value.forEach((x, i) => {
    const at = `satelliteKinds[${i}]`;
    const v = typeof x === "string" ? { name: x } : x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
    if (!v) return problems.push(`${at} はオブジェクトで指定`);
    const name = typeof v.name === "string" ? nfkc(v.name).trim() : "";
    if (!name) return problems.push(`${at} に name（種別の名前）なし`);
    if (name === ANY_KIND || out.some((k) => fold(nfkc(k.name)) === fold(name))) {
      return problems.push(`${at} の name「${name}」は${name === ANY_KIND ? "依頼の「任意」と同じ" : "重複"}`);
    }
    if (name.length > NAME_LIMIT) return problems.push(`${at} の name は ${NAME_LIMIT} 文字まで`);
    const base = BUILT_IN.find((k) => fold(k.name) === fold(name)) ?? null;
    let match = base !== null && !("match" in v) ? base.match : null;
    const given = v.match;
    if (typeof given === "string" && given.trim()) {
      try {
        match = new RegExp(given, "i");
      } catch {
        problems.push(`${at} の match は正規表現として読み込み不可`);
      }
    } else if (given !== undefined && given !== null && given !== "") problems.push(`${at} の match は正規表現（文字列）で指定`);
    const words = Array.isArray(v.words) && v.words.every((w) => typeof w === "string")
      ? (v.words as string[]).map((w) => w.trim()).filter(Boolean) : base ? [...base.words] : [];
    let en = base ? base.en : isAscii(name) ? name : "";
    if (typeof v.en === "string") en = nfkc(v.en).trim();
    const bool = (b: unknown, key: string, fallback: boolean) => {
      if (b === undefined || b === null) return fallback;
      if (typeof b === "boolean") return b;
      problems.push(`${at} の ${key} は true か false で指定`);
      return fallback;
    };
    out.push(new SatelliteKind(name, match, words, bool(v.daylight, "daylight", base ? base.daylight : true), bool(v.clouds, "clouds", base ? base.clouds : true), en));
  });
  return out.length ? new SatelliteKinds(out) : DEFAULT_KINDS;
}

let current: SatelliteKinds = DEFAULT_KINDS;

/** 使う種別を決める（null は既定）。 */
export function setKinds(value: SatelliteKinds | null): void {
  current = value ?? DEFAULT_KINDS;
}

/** 使っている種別。 */
export const kinds = (): SatelliteKinds => current;
