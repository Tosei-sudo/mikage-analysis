// 撮像依頼を渡す衛星システム（requestExports）のうち、日次の計算が使うところ（MIKAGE の mikage/core/request/systems.py を移したもの）:
// どの衛星を持つか（kind・series・satellites）・1 日の上限（limit・quota）・シーンの大きさ・軌道で割り当てるか・まとめ・分担・使用時間。
// ファイルの書き方（列・JSON Schema・結果ファイル…）は読まない。並びは order、なければ書いた順。DOM なし。

/** 衛星の使用時間（useTime）: 秒。システムの衛星ごと（モードをまとめて）。 */
export interface UseTime {
  /** パスの最初の撮像の前に足す秒（setupSeconds）。 */
  setup: number;
  /** 1 パスの上限（perPass）。null は上限なし。 */
  perPass: number | null;
  /** 1 日（JST）の上限（perDay）。null は上限なし。 */
  perDay: number | null;
}

export const limited = (u: UseTime): boolean => u.perPass !== null || u.perDay !== null;

/** システム 1 つ（requestExports の 1 項目のうち日次の計算が使うところ）。 */
export interface ExportSystem {
  system: string;
  label: string;
  kind: string;
  /** 衛星の種別（空はすべての種別）。 */
  kinds: string[];
  series: string[];
  satellites: string[];
  order: number;
  /** 1 日の上限: {count, scenes}。 */
  limit: { count?: number; scenes?: number };
  /** 区分ごとの 1 日の上限: {定点, 臨時}。 */
  quota: Record<string, number>;
  /** モードが言わないときのシーン（km、幅・長さ）。 */
  sceneKm: [number, number];
  orbit: boolean;
  merge: boolean;
  /** まとめた依頼が撮像の中に残す余白（m）。 */
  mergeMargin: number;
  share: boolean;
  useTime: UseTime;
}

/** すべての種別の kind。 */
export const ALL_KINDS = ["両方", "すべて", "任意"];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function texts(v: unknown): string[] {
  if (typeof v === "string") return v.split(/[,、]/).map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(v)) {
    // Python の str(x)（True・False も数に入る）
    return v.filter((x) => typeof x === "string" || typeof x === "number" || typeof x === "boolean")
      .map((x) => (typeof x === "boolean" ? (x ? "True" : "False") : String(x)).trim()).filter(Boolean);
  }
  return [];
}

/** useTime: {"setupSeconds": 秒, "perPass": 秒, "perDay": 秒}（どれも省略可）。 */
export function useTimeOf(value: unknown, at: string, problems: string[]): UseTime {
  if (value === null || value === undefined) return { setup: 0, perPass: null, perDay: null };
  if (!isRecord(value)) {
    problems.push(`${at} は {"setupSeconds": 秒, "perPass": 秒, "perDay": 秒} で指定`);
    return { setup: 0, perPass: null, perDay: null };
  }
  let setup: unknown = "setupSeconds" in value ? value.setupSeconds : 0;
  if (!(isNumber(setup) && setup >= 0)) {
    problems.push(`${at}.setupSeconds は 0 以上の数（秒）で指定`);
    setup = 0;
  }
  const lim: Record<string, number | null> = {};
  for (const key of ["perPass", "perDay"]) {
    const n = value[key];
    if (n === null || n === undefined) lim[key] = null;
    else if (isNumber(n) && n > 0) lim[key] = n;
    else {
      problems.push(`${at}.${key} は 0 より大きい数（秒）で指定（上限なしは書かない）`);
      lim[key] = null;
    }
  }
  return { setup: setup as number, perPass: lim.perPass, perDay: lim.perDay };
}

/** requestExports の 1 項目のシステム。使えないときは null（理由は problems）。 */
export function exportSystemOf(value: unknown, problems: string[], index: number): ExportSystem | null {
  const at = `requestExports[${index}]`;
  if (!isRecord(value)) {
    problems.push(`${at} はオブジェクトで指定`);
    return null;
  }
  const name = value.system;
  if (typeof name !== "string" || !name.trim()) {
    problems.push(`${at} に system（システム名）なし`);
    return null;
  }
  let kind: unknown = "kind" in value ? value.kind : "両方";
  let kinds: string[];
  if ((typeof kind === "string" && ALL_KINDS.includes(kind.trim())) || kind === null || kind === "" || (Array.isArray(kind) && !kind.length)) {
    kind = "両方";
    kinds = [];
  } else if (typeof kind === "string") {
    kind = kind.trim();
    kinds = [kind as string];
  } else if (Array.isArray(kind) && kind.length && kind.every((k) => typeof k === "string" && k.trim())) {
    kinds = [...new Set(kind.map((k: string) => k.trim()))];
    kind = kinds.join("・");
  } else {
    problems.push(`${at} の kind は種別の名前（satelliteKinds の name、光学・SAR など）かその配列、または 両方 で指定`);
    kind = "両方";
    kinds = [];
  }
  const limit: { count?: number; scenes?: number } = {};
  if (isRecord(value.limit)) {
    for (const k of ["count", "scenes"] as const) {
      const n = value.limit[k];
      if (isNumber(n) && n >= 0) limit[k] = Math.trunc(n);
      else if (k in value.limit) problems.push(`${at} の limit.${k} は 0 以上の数で指定`);
    }
  }
  const quota: Record<string, number> = {};
  if (isRecord(value.quota)) {
    for (const [k, n] of Object.entries(value.quota)) {
      if ((k === "定点" || k === "臨時") && isNumber(n) && n >= 0) quota[k] = Math.trunc(n);
      else problems.push(`${at} の quota は {"定点": 数, "臨時": 数} で指定`);
    }
  }
  const scene = value.sceneKm;
  let sceneKm: [number, number] = [10, 10];
  if (Array.isArray(scene) && scene.length === 2 && scene.every((x) => isNumber(x) && x > 0)) sceneKm = [scene[0], scene[1]];
  else if (isNumber(scene) && scene > 0) sceneKm = [scene, scene];
  else if (scene !== undefined && scene !== null) problems.push(`${at} の sceneKm は [幅, 長さ]（km）で指定`);
  const flags: Record<string, boolean> = {};
  for (const key of ["orbit", "merge", "share"]) {
    const v = key in value ? value[key] : true;
    if (typeof v !== "boolean") {
      problems.push(`${at} の ${key} は true か false で指定`);
      flags[key] = true;
    } else flags[key] = v;
  }
  let margin: unknown = "mergeMargin" in value ? value.mergeMargin : 500;
  if (!(isNumber(margin) && margin >= 0)) {
    problems.push(`${at} の mergeMargin は 0 以上の数（メートル）で指定`);
    margin = 500;
  }
  const label = value.label;
  return {
    system: name.trim(),
    label: typeof label === "string" && label ? label : name.trim(),
    kind: kind as string,
    kinds,
    series: texts(value.series),
    satellites: texts(value.satellites),
    order: isNumber(value.order) ? value.order : index,
    limit,
    quota,
    sceneKm,
    orbit: flags.orbit,
    merge: flags.merge,
    mergeMargin: margin as number,
    share: flags.share,
    useTime: useTimeOf(value.useTime, `${at}.useTime`, problems),
  };
}

/** requestExports を試す順に（order、同じなら書いた順）。同じ名前のシステムの 2 つ目からは除く。 */
export function exportSystemsOf(value: unknown, problems: string[]): ExportSystem[] {
  if (!Array.isArray(value)) {
    problems.push("requestExports は配列で指定");
    return [];
  }
  const out: ExportSystem[] = [];
  const seen = new Set<string>();
  value.forEach((v, i) => {
    const s = exportSystemOf(v, problems, i);
    if (s === null) return;
    if (seen.has(s.system)) {
      problems.push(`requestExports の system「${s.system}」が重複`);
      return;
    }
    seen.add(s.system);
    out.push(s);
  });
  return out.map((s, i) => ({ s, i })).sort((a, b) => a.s.order - b.s.order || a.i - b.i).map((x) => x.s);
}
