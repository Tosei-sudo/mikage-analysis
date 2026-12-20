// 表示の部品「天空図」（MIKAGE の見通しの天空図: 点から見た空、上が北・中心が真上・外周が地平線）の画面に依らないところ:
// 見え方（opts）、MIKAGE の窓口（mikage/view/sky）の答え、図の座標、一覧の言い方。窓と撮像機会は MIKAGE が計算する
// （core/dash_views/sky.py: 見通しのドックと同じ窓・sight_search）。ページは描くだけ。DOM なし（単体テストが読む）。

/** 期間（日）: はじめと上限（MIKAGE の窓口の state にもある）。 */
export const SKY_DAYS = 7;
export const SKY_MAX_DAYS = 14;

export interface SkyOpts {
  /** 期間（今から何日）。 */
  days: number;
  /** 種別・衛星名で絞る（空はすべて）。 */
  kinds: string[];
  satellites: string;
  /** 一覧に窓の外の回も出す。 */
  outside: boolean;
  /** 光学は中まで日が差す回だけ（見通しのドックの「中まで日が差す回だけ」）。 */
  sunInside: boolean;
}

export const DEFAULT_SKY_OPTS: SkyOpts = { days: SKY_DAYS, kinds: [], satellites: "", outside: false, sunInside: false };

export function skyOptsOf(opts: Record<string, unknown>, most = SKY_MAX_DAYS): SkyOpts {
  const d = DEFAULT_SKY_OPTS;
  const days = typeof opts.days === "number" && Number.isInteger(opts.days) && opts.days >= 1 && opts.days <= most ? opts.days : Math.min(d.days, most);
  return {
    days,
    kinds: Array.isArray(opts.kinds) ? opts.kinds.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 20) : d.kinds,
    satellites: typeof opts.satellites === "string" ? opts.satellites.slice(0, 500) : d.satellites,
    outside: typeof opts.outside === "boolean" ? opts.outside : d.outside,
    sunInside: typeof opts.sunInside === "boolean" ? opts.sunInside : d.sunInside,
  };
}

export function skyOptsValue(o: SkyOpts): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (JSON.stringify(v) !== JSON.stringify((DEFAULT_SKY_OPTS as unknown as Record<string, unknown>)[k])) out[k] = v;
  return out;
}

/** 衛星名の欄（カンマ・読点・改行区切り）→ 名前の並び。 */
export const satelliteNames = (text: string): string[] => [...new Set(text.split(/[,、\n]/).map((x) => x.trim()).filter(Boolean))].slice(0, 50);

/** 撮像機会 1 回（MIKAGE の窓口の答え）。 */
export interface SkyPass {
  time: number;
  /** 「SAR-Y1（スポットライト）」。 */
  satellite: string;
  name: string;
  mode: string;
  sar: boolean;
  /** 対象から衛星を見た方位・仰角（°）。 */
  azimuth: number;
  elevation: number;
  incidence: number;
  offNadir: number;
  side: string;
  ascending: boolean;
  /** 窓に入る・窓の縁から 1° 以内。 */
  inside: boolean;
  edge: boolean;
  /** 届く奥行き（「0.0〜2.4 m」）・日差し（中まで・開口部のみ・日陰、光学だけ）・重なり（SAR、建物から作った窓だけ）。 */
  depth: string;
  sun: string;
  overlap: string;
  /** 前後の傾き（「前 8.2°」、振らない衛星は「—」）と、前後に振って窓に入れた回か。 */
  squint: string;
  swung: boolean;
}

export interface SkyAnswer {
  target: { id: string; name: string; lon: number; lat: number; height: number; opening: string; closed: boolean };
  /** 窓: [方位, 下の仰角, 上の仰角]（1° ごと。建物から作った窓は同じ方位に複数のことがある）。 */
  window: { rows: [number, number, number][]; made: "buildings" | "opening"; text: string };
  start: number;
  end: number;
  satellites: number;
  passes: SkyPass[];
  problems: string[];
}

/** 一覧に出す回（窓に入る回。「窓の外も」なら全部。「中まで日が差す回だけ」なら光学の日陰・開口部のみを除く）。 */
export function shownPasses(passes: SkyPass[], o: Pick<SkyOpts, "outside" | "sunInside">): SkyPass[] {
  return passes.filter((p) => (o.outside || p.inside) && !(o.sunInside && p.inside && p.sun && p.sun !== "中まで"));
}

/** 見通しのドックと同じ見出しの文（「撮像機会 17 回のうち、窓に入るのは 2 回（…）。うち 1 回は前後に振って窓に入れる」）。 */
export function skySummary(a: Pick<SkyAnswer, "passes" | "problems">, o: Pick<SkyOpts, "sunInside">, when: string): string {
  const inside = a.passes.filter((p) => p.inside);
  let text = `撮像機会 ${a.passes.length} 回のうち、窓に入るのは ${inside.length} 回（${when}）`;
  const turned = inside.filter((p) => p.swung).length;
  if (turned) text += `。うち ${turned} 回は前後に振って窓に入れる`;
  const hidden = o.sunInside ? inside.filter((p) => p.sun && p.sun !== "中まで").length : 0;
  if (hidden) text += `。中まで日が差さない ${hidden} 回は除外`;
  if (!inside.length && a.passes.length && !a.passes.some((p) => p.squint !== "—")) {
    text += "。真横でしか撮らない衛星では、開口部の向きによっては窓に入らない（前後に振れる衛星なら入ることがある）";
  }
  const overlapping = inside.filter((p) => p.overlap && p.overlap !== "なし").length;
  if (overlapping) text += `。SAR の ${overlapping} 回は点と同じ距離に建物の面が重なる（「重なり」の列）`;
  if (a.problems.length) text += `。${a.problems.join("、")}`;
  return text;
}

/** 「降交・右」（見通しのドックの方向の列）。 */
export const wayText = (p: Pick<SkyPass, "ascending" | "side">): string => `${p.ascending ? "昇交" : "降交"}・${p.side === "right" ? "右" : "左"}`;

/** 「34.2°」「58.0°（縁）」。 */
export const angleText = (p: Pick<SkyPass, "incidence" | "edge">): string => `${p.incidence.toFixed(1)}°${p.edge ? "（縁）" : ""}`;

/** 図の点（中心 c・半径 r。上が北・時計回り、外周が仰角 0°・中心が 90°）。 */
export function skyXY(c: number, r: number, azimuth: number, elevation: number): [number, number] {
  const k = (r * (90 - Math.max(0, Math.min(90, elevation)))) / 90;
  const a = (azimuth * Math.PI) / 180;
  return [c + k * Math.sin(a), c - k * Math.cos(a)];
}

/** 窓の SVG の path（方位 ±0.5° × 下〜上の四角を並べる）。 */
export function windowPath(rows: [number, number, number][], c: number, r: number): string {
  const f = (v: number) => Math.round(v * 10) / 10;
  return rows.map(([az, lo, hi]) => {
    const pts = [skyXY(c, r, az - 0.5, hi), skyXY(c, r, az + 0.5, hi), skyXY(c, r, az + 0.5, lo), skyXY(c, r, az - 0.5, lo)];
    return `M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join("L")}Z`;
  }).join("");
}
